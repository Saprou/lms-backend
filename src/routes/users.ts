import { Router } from "express";
import { Prisma, Role } from "@prisma/client";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { paginationMeta, parsePagination } from "../lib/pagination.js";

const router = Router();

const studentSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  approved: true,
  blocked: true,
  createdAt: true,
  level: { select: { id: true, name: true } },
} as const;

function studentSearchFilter(query: { search?: unknown; q?: unknown }): Prisma.UserWhereInput {
  const raw = String(query.search ?? query.q ?? "").trim();
  if (!raw) return {};

  return {
    OR: [
      { name: { contains: raw } },
      { email: { contains: raw } },
      { phone: { contains: raw } },
      { level: { name: { contains: raw } } },
    ],
  };
}

async function listStudents(
  where: Prisma.UserWhereInput,
  orderBy: Prisma.UserOrderByWithRelationInput | Prisma.UserOrderByWithRelationInput[],
  query: { page?: unknown; limit?: unknown; search?: unknown; q?: unknown }
) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const filteredWhere: Prisma.UserWhereInput = {
    AND: [where, studentSearchFilter(query)],
  };
  const [total, students] = await Promise.all([
    prisma.user.count({ where: filteredWhere }),
    prisma.user.findMany({
      where: filteredWhere,
      select: studentSelect,
      orderBy,
      skip,
      take: limit,
    }),
  ]);
  return {
    students,
    pagination: paginationMeta(total, page, limit),
  };
}

router.get("/", requireAuth, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { limit: 20 });
  const where = { id: { not: req.user!.id } };

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        approved: true,
        blocked: true,
        image: true,
        level: { select: { id: true, name: true } },
      },
      orderBy: { name: "asc" },
      skip,
      take: limit,
    }),
  ]);

  return res.json({
    users,
    pagination: paginationMeta(total, page, limit),
  });
});

/** All students (pending, active, and blocked) */
router.get(
  "/all",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    return res.json(
      await listStudents(
        { role: Role.STUDENT },
        [{ createdAt: "desc" }, { name: "asc" }],
        req.query
      )
    );
  }
);

/** Pending student registrations awaiting instructor approval */
router.get(
  "/pending",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    return res.json(
      await listStudents(
        { role: Role.STUDENT, approved: false, blocked: false },
        { createdAt: "asc" },
        req.query
      )
    );
  }
);

/** Approved (active) students the instructor can block */
router.get(
  "/students",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    return res.json(
      await listStudents(
        { role: Role.STUDENT, approved: true, blocked: false },
        { name: "asc" },
        req.query
      )
    );
  }
);

/** Blocked students the instructor can unblock */
router.get(
  "/blocked",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    return res.json(
      await listStudents(
        { role: Role.STUDENT, blocked: true },
        { name: "asc" },
        req.query
      )
    );
  }
);

router.post(
  "/:userId/approve",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    const { userId } = req.params;

    const student = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, approved: true, blocked: true, levelId: true },
    });

    if (!student || student.role !== Role.STUDENT) {
      return res.status(404).json({ error: "Student not found" });
    }

    if (student.blocked) {
      return res.status(400).json({ error: "Unblock the student before approving" });
    }

    if (student.approved) {
      return res.json({ user: student, alreadyApproved: true });
    }

    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: { approved: true },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          approved: true,
          blocked: true,
          levelId: true,
          level: { select: { id: true, name: true } },
        },
      });

      if (updated.levelId) {
        const levelCourses = await tx.course.findMany({
          where: { levelId: updated.levelId },
          select: { id: true },
        });
        if (levelCourses.length > 0) {
          await tx.enrollment.createMany({
            data: levelCourses.map((course) => ({
              userId: updated.id,
              courseId: course.id,
            })),
            skipDuplicates: true,
          });
        }
      }

      return updated;
    });

    return res.json({ user });
  }
);

router.post(
  "/:userId/reject",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    const { userId } = req.params;

    const student = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, approved: true },
    });

    if (!student || student.role !== Role.STUDENT) {
      return res.status(404).json({ error: "Student not found" });
    }

    if (student.approved) {
      return res.status(400).json({ error: "Cannot reject an approved student" });
    }

    await prisma.user.delete({ where: { id: userId } });
    return res.json({ ok: true });
  }
);

router.post(
  "/:userId/block",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    const { userId } = req.params;

    const student = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, blocked: true },
    });

    if (!student || student.role !== Role.STUDENT) {
      return res.status(404).json({ error: "Student not found" });
    }

    const user = await prisma.user.update({
      where: { id: userId },
      data: { blocked: true },
      select: studentSelect,
    });

    return res.json({ user });
  }
);

router.post(
  "/:userId/unblock",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    const { userId } = req.params;

    const student = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, blocked: true },
    });

    if (!student || student.role !== Role.STUDENT) {
      return res.status(404).json({ error: "Student not found" });
    }

    const user = await prisma.user.update({
      where: { id: userId },
      data: { blocked: false },
      select: studentSelect,
    });

    return res.json({ user });
  }
);

export default router;
