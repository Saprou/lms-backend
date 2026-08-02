import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

const optionSchema = z.object({
  text: z.string().min(1),
  isCorrect: z.boolean(),
});

const questionSchema = z.object({
  prompt: z.string().min(1),
  options: z.array(optionSchema).min(2),
});

const createSchema = z.object({
  lessonId: z.string(),
  title: z.string().min(1),
  questions: z.array(questionSchema).min(1),
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const data = createSchema.parse(req.body);

    const lesson = await prisma.lesson.findUnique({
      where: { id: data.lessonId },
      include: { module: { include: { course: true } } },
    });
    if (!lesson || lesson.module.course.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const quiz = await prisma.quiz.create({
      data: {
        title: data.title,
        lessonId: data.lessonId,
        questions: {
          create: data.questions.map((q, qi) => ({
            prompt: q.prompt,
            order: qi,
            options: {
              create: q.options.map((o) => ({
                text: o.text,
                isCorrect: o.isCorrect,
              })),
            },
          })),
        },
      },
      include: {
        questions: {
          orderBy: { order: "asc" },
          include: { options: true },
        },
      },
    });

    return res.status(201).json({ quiz });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create quiz" });
  }
});

const submitSchema = z.object({
  answers: z.record(z.string(), z.string()),
});

router.post("/:quizId/submit", requireAuth, async (req, res) => {
  try {
    const { quizId } = req.params;
    const { answers } = submitSchema.parse(req.body);

    const quiz = await prisma.quiz.findUnique({
      where: { id: quizId },
      include: {
        questions: { include: { options: true } },
        lesson: { include: { module: true } },
      },
    });
    if (!quiz) {
      return res.status(404).json({ error: "Not found" });
    }

    const enrolled = await prisma.enrollment.findUnique({
      where: {
        userId_courseId: {
          userId: req.user!.id,
          courseId: quiz.lesson.module.courseId,
        },
      },
    });
    if (!enrolled) {
      return res.status(403).json({ error: "Forbidden" });
    }

    let score = 0;
    const maxScore = quiz.questions.length;

    for (const question of quiz.questions) {
      const selectedOptionId = answers[question.id];
      if (!selectedOptionId) continue;
      const correct = question.options.find((o) => o.isCorrect);
      if (correct && correct.id === selectedOptionId) {
        score += 1;
      }
    }

    const attempt = await prisma.quizAttempt.create({
      data: {
        userId: req.user!.id,
        quizId,
        score,
        maxScore,
        answers,
      },
    });

    return res.status(201).json({ attempt, score, maxScore });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to submit quiz" });
  }
});

export default router;
