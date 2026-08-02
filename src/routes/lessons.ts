import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

async function getLessonWithCourse(lessonId: string) {
  return prisma.lesson.findUnique({
    where: { id: lessonId },
    include: {
      module: { include: { course: true } },
    },
  });
}

function stripQuizCorrect<T extends { questions: { options: { isCorrect: boolean }[] }[] }>(
  quiz: T
) {
  return {
    ...quiz,
    questions: quiz.questions.map((q) => ({
      ...q,
      options: q.options.map(({ isCorrect: _, ...opt }) => opt),
    })),
  };
}

router.get("/:lessonId", requireAuth, async (req, res) => {
  const { lessonId } = req.params;

  const lessonMeta = await getLessonWithCourse(lessonId);
  if (!lessonMeta) {
    return res.status(404).json({ error: "Not found" });
  }

  const { course } = lessonMeta.module;
  const isInstructor = req.user!.id === course.instructorId;

  if (!isInstructor) {
    const enrolled = await prisma.enrollment.findUnique({
      where: {
        userId_courseId: { userId: req.user!.id, courseId: course.id },
      },
    });
    if (!enrolled && !course.published) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (!enrolled) {
      return res.status(403).json({ error: "Forbidden" });
    }
  }

  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    include: {
      blocks: { orderBy: { order: "asc" } },
      quizzes: {
        include: {
          questions: {
            orderBy: { order: "asc" },
            include: { options: true },
          },
        },
      },
      module: {
        include: {
          course: {
            select: {
              id: true,
              title: true,
              instructorId: true,
            },
          },
        },
      },
    },
  });

  if (!lesson) {
    return res.status(404).json({ error: "Not found" });
  }

  const payload = isInstructor
    ? lesson
    : {
        ...lesson,
        quizzes: lesson.quizzes.map(stripQuizCorrect),
      };

  return res.json({ lesson: payload });
});

const blockSchema = z.object({
  type: z.enum(["VIDEO", "IMAGE", "TEXT"]),
  content: z.string(),
  mediaUrl: z.string().nullable().optional(),
  order: z.number().int().min(0).optional(),
});

const patchSchema = z.object({
  title: z.string().min(1).optional(),
  durationMin: z.number().int().min(0).optional(),
  blocks: z.array(blockSchema).optional(),
});

router.patch("/:lessonId", requireAuth, async (req, res) => {
  try {
    const { lessonId } = req.params;
    const lessonMeta = await getLessonWithCourse(lessonId);
    if (!lessonMeta || lessonMeta.module.course.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const data = patchSchema.parse(req.body);

    if (data.blocks !== undefined) {
      await prisma.lessonBlock.deleteMany({ where: { lessonId } });
    }

    const lesson = await prisma.lesson.update({
      where: { id: lessonId },
      data: {
        ...(data.title !== undefined && { title: data.title }),
        ...(data.durationMin !== undefined && { durationMin: data.durationMin }),
        ...(data.blocks !== undefined && {
          blocks: {
            create: data.blocks.map((b, i) => ({
              type: b.type,
              content: b.content,
              mediaUrl: b.mediaUrl ?? null,
              order: b.order ?? i,
            })),
          },
        }),
      },
      include: {
        blocks: { orderBy: { order: "asc" } },
        module: { include: { course: { select: { id: true, title: true } } } },
      },
    });

    return res.json({ lesson });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update lesson" });
  }
});

export default router;
