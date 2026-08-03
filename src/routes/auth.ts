import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { Role } from "@prisma/client";
import { requireAuthAllowPending, signToken } from "../middleware/auth.js";

const router = Router();

/** Keep digits only so +20 1xx and 01xx can match consistently. */
export function normalizePhone(input: string): string {
  const digits = input.replace(/\D/g, "");
  // Convert Egypt international 20xxxxxxxxxx → 0xxxxxxxxxx
  if (digits.startsWith("20") && digits.length >= 12) {
    return `0${digits.slice(2)}`;
  }
  return digits;
}

function looksLikeEmail(value: string) {
  return value.includes("@");
}

const phoneSchema = z
  .string()
  .min(8, "Phone number is required")
  .max(20)
  .transform(normalizePhone)
  .refine((v) => /^\d{8,15}$/.test(v), {
    message: "Enter a valid mobile phone number",
  });

const signupSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  phone: phoneSchema,
  password: z.string().min(6),
  levelId: z.string().min(1),
});

router.post("/signup", async (req, res) => {
  try {
    const data = signupSchema.parse(req.body);

    const level = await prisma.level.findUnique({ where: { id: data.levelId } });
    if (!level) {
      return res.status(400).json({ error: "Invalid level" });
    }

    const emailExists = await prisma.user.findUnique({
      where: { email: data.email.toLowerCase() },
    });
    if (emailExists) {
      return res.status(400).json({ error: "Email already registered" });
    }

    const phoneExists = await prisma.user.findUnique({
      where: { phone: data.phone },
    });
    if (phoneExists) {
      return res.status(400).json({ error: "Phone number already registered" });
    }

    const passwordHash = await bcrypt.hash(data.password, 10);
    const user = await prisma.user.create({
      data: {
        name: data.name,
        email: data.email.toLowerCase(),
        phone: data.phone,
        passwordHash,
        role: Role.STUDENT,
        approved: false,
        blocked: false,
        levelId: data.levelId,
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        approved: true,
        blocked: true,
        image: true,
        levelId: true,
        level: { select: { id: true, name: true } },
      },
    });

    return res.status(201).json({
      user,
      message: "Account created. Waiting for instructor approval.",
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Signup failed" });
  }
});

const loginSchema = z.object({
  /** Email or mobile phone */
  identifier: z.string().min(3),
  password: z.string().min(1),
});

router.post("/login", async (req, res) => {
  try {
    // Back-compat: accept { email } from older clients as identifier
    const body = {
      identifier: req.body.identifier ?? req.body.email,
      password: req.body.password,
    };
    const data = loginSchema.parse(body);
    const raw = data.identifier.trim();

    const user = looksLikeEmail(raw)
      ? await prisma.user.findUnique({
          where: { email: raw.toLowerCase() },
          include: { level: { select: { id: true, name: true } } },
        })
      : await prisma.user.findUnique({
          where: { phone: normalizePhone(raw) },
          include: { level: { select: { id: true, name: true } } },
        });

    if (!user) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const valid = await bcrypt.compare(data.password, user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const authUser = {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      approved: user.approved,
      blocked: user.blocked,
      image: user.image,
      levelId: user.levelId,
      level: user.level,
    };
    const token = signToken(authUser);

    return res.json({ token, user: authUser });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Login failed" });
  }
});

router.get("/me", requireAuthAllowPending, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      approved: true,
      blocked: true,
      image: true,
      levelId: true,
      level: { select: { id: true, name: true } },
    },
  });
  if (!user) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  return res.json({ user });
});

export default router;
