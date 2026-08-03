import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import type { Role } from "@prisma/client";
import { prisma } from "../lib/db.js";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  approved: boolean;
  blocked: boolean;
  image: string | null;
  levelId?: string | null;
  level?: { id: string; name: string } | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET || "change-me";

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  approved: true,
  blocked: true,
  image: true,
  levelId: true,
  level: { select: { id: true, name: true } },
} as const;

export function signToken(user: Pick<AuthUser, "id" | "role" | "email" | "name" | "image">): string {
  return jwt.sign(
    { id: user.id, role: user.role, email: user.email, name: user.name, image: user.image },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

async function loadUserFromRequest(req: Request): Promise<AuthUser | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;

  const token = header.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { id: string };
    return prisma.user.findUnique({
      where: { id: payload.id },
      select: userSelect,
    });
  } catch {
    return null;
  }
}

function isStudentPending(user: AuthUser) {
  return user.role === "STUDENT" && !user.approved;
}

function isStudentBlocked(user: AuthUser) {
  return user.role === "STUDENT" && user.blocked;
}

/** Authenticate only — pending/blocked students allowed (for /me status pages). */
export async function requireAuthAllowPending(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const user = await loadUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  req.user = user;
  next();
}

/** Authenticate and block students who are pending or blocked. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await loadUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  if (isStudentBlocked(user)) {
    return res.status(403).json({
      error: "Your account has been blocked by an instructor",
      code: "ACCOUNT_BLOCKED",
    });
  }
  if (isStudentPending(user)) {
    return res.status(403).json({
      error: "Your account is pending instructor approval",
      code: "PENDING_APPROVAL",
    });
  }
  req.user = user;
  next();
}

export function optionalAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return next();
  }

  const token = header.slice(7);
  jwt.verify(token, JWT_SECRET, async (err, decoded) => {
    if (err || !decoded || typeof decoded !== "object" || !("id" in decoded)) {
      return next();
    }
    const user = await prisma.user.findUnique({
      where: { id: decoded.id as string },
      select: userSelect,
    });
    if (user && !isStudentPending(user) && !isStudentBlocked(user)) {
      req.user = user;
    }
    next();
  });
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    next();
  };
}
