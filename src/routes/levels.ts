import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();

/** Public list for signup (active levels only) */
router.get("/", async (_req, res) => {
  const levels = await prisma.level.findMany({
    orderBy: [{ order: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      description: true,
      order: true,
    },
  });
  return res.json({ levels });
});

const createSchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(2000).optional().nullable(),
  order: z.number().int().min(0).optional(),
});

router.post("/", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const data = createSchema.parse(req.body);
    const maxOrder = await prisma.level.aggregate({ _max: { order: true } });
    const level = await prisma.level.create({
      data: {
        name: data.name.trim(),
        description: data.description?.trim() || null,
        order: data.order ?? (maxOrder._max.order ?? -1) + 1,
        createdById: req.user!.id,
      },
    });
    return res.status(201).json({ level });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create level" });
  }
});

const patchSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  description: z.string().max(2000).optional().nullable(),
  order: z.number().int().min(0).optional(),
});

router.patch("/:levelId", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const { levelId } = req.params;
    const existing = await prisma.level.findUnique({ where: { id: levelId } });
    if (!existing) {
      return res.status(404).json({ error: "Not found" });
    }

    const data = patchSchema.parse(req.body);
    const level = await prisma.level.update({
      where: { id: levelId },
      data: {
        ...(data.name !== undefined ? { name: data.name.trim() } : {}),
        ...(data.description !== undefined
          ? { description: data.description?.trim() || null }
          : {}),
        ...(data.order !== undefined ? { order: data.order } : {}),
      },
    });
    return res.json({ level });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update level" });
  }
});

router.delete("/:levelId", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  const { levelId } = req.params;
  const existing = await prisma.level.findUnique({
    where: { id: levelId },
    include: { _count: { select: { users: true, courses: true } } },
  });
  if (!existing) {
    return res.status(404).json({ error: "Not found" });
  }
  if (existing._count.users > 0) {
    return res.status(400).json({
      error: "Cannot delete a level that has students assigned",
    });
  }
  if (existing._count.courses > 0) {
    return res.status(400).json({
      error: "Cannot delete a level that has courses assigned",
    });
  }
  await prisma.level.delete({ where: { id: levelId } });
  return res.json({ ok: true });
});

export default router;
