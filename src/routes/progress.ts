import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

const schema = z.object({
  lessonId: z.string(),
  watchPosition: z.number().min(0).optional(),
  completed: z.boolean().optional(),
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const data = schema.parse(req.body);

    const lesson = await prisma.lesson.findUnique({
      where: { id: data.lessonId },
      include: { module: { include: { course: true } } },
    });
    if (!lesson) {
      return res.status(404).json({ error: "Not found" });
    }

    const enrolled = await prisma.enrollment.findUnique({
      where: {
        userId_courseId: {
          userId: req.user!.id,
          courseId: lesson.module.courseId,
        },
      },
    });
    if (!enrolled) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const progress = await prisma.lessonProgress.upsert({
      where: {
        userId_lessonId: { userId: req.user!.id, lessonId: data.lessonId },
      },
      create: {
        userId: req.user!.id,
        lessonId: data.lessonId,
        watchPosition: data.watchPosition ?? 0,
        completed: data.completed ?? false,
      },
      update: {
        ...(data.watchPosition !== undefined && { watchPosition: data.watchPosition }),
        ...(data.completed !== undefined && { completed: data.completed }),
      },
    });

    return res.json({ progress });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update progress" });
  }
});

export default router;
