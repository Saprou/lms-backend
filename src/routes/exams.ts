import { Router } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import {
  createNotifications,
  getActiveStudentIdsByLevel,
} from "../lib/notifications.js";
import { paginationMeta, parsePagination } from "../lib/pagination.js";

const router = Router();

function isWithinWindow(
  exam: { opensAt: Date | null; closesAt: Date | null },
  now = new Date()
) {
  if (exam.opensAt && now < exam.opensAt) return false;
  if (exam.closesAt && now > exam.closesAt) return false;
  return true;
}

function stripExamCorrect(exam: {
  questions: { options: { isCorrect: boolean }[] }[];
}) {
  return {
    ...exam,
    questions: exam.questions.map((q) => ({
      ...q,
      options: q.options.map(({ isCorrect: _, ...opt }) => opt),
    })),
  };
}

function stripExamQuestions(exam: {
  questions: { options: { isCorrect: boolean }[] }[];
}) {
  return exam.questions.map((q) => ({
    ...q,
    options: q.options.map(({ isCorrect: _, ...opt }) => opt),
  }));
}

async function getExamForStudent(examId: string, userId: string, levelId?: string | null) {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: {
      course: true,
      level: { select: { id: true, name: true } },
      questions: {
        orderBy: { order: "asc" },
        include: { options: true },
      },
    },
  });
  if (!exam) return null;
  if (!levelId || exam.levelId !== levelId) return null;
  return exam;
}

const optionSchema = z.object({
  text: z.string().min(1),
  isCorrect: z.boolean(),
});

const questionSchema = z.object({
  prompt: z.string().min(1),
  type: z.enum(["MCQ", "SHORT_ANSWER"]),
  points: z.number().int().min(1),
  options: z.array(optionSchema).optional(),
});

const createSchema = z.object({
  levelId: z.string().min(1),
  courseId: z.string().min(1).optional().nullable(),
  title: z.string().min(1),
  description: z.string().optional(),
  passage: z.string().optional(),
  durationMin: z.number().int().min(1),
  opensAt: z.string().datetime().optional(),
  closesAt: z.string().datetime().optional(),
  questions: z.array(questionSchema).min(1),
});

router.get("/", requireAuth, async (req, res) => {
  const isInstructor = req.user!.role === Role.INSTRUCTOR;
  const { page, limit, skip } = parsePagination(req.query, { limit: 12 });

  const where = isInstructor
    ? { instructorId: req.user!.id }
    : { levelId: req.user!.levelId ?? "__none__" };

  const [total, exams] = await Promise.all([
    prisma.exam.count({ where }),
    prisma.exam.findMany({
      where,
      include: {
        course: { select: { id: true, title: true } },
        level: { select: { id: true, name: true } },
        _count: { select: { questions: true, attempts: true } },
        ...(!isInstructor
          ? {
              attempts: {
                where: { userId: req.user!.id },
                orderBy: { startedAt: "desc" as const },
                take: 1,
                select: {
                  id: true,
                  status: true,
                  score: true,
                  maxScore: true,
                },
              },
            }
          : {}),
      },
      orderBy: { opensAt: "asc" },
      skip,
      take: limit,
    }),
  ]);

  return res.json({
    exams,
    pagination: paginationMeta(total, page, limit),
  });
});

router.post("/", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const data = createSchema.parse(req.body);

    const level = await prisma.level.findUnique({ where: { id: data.levelId } });
    if (!level) {
      return res.status(400).json({ error: "Invalid level" });
    }

    let courseId: string | null = data.courseId ?? null;
    if (courseId) {
      const course = await prisma.course.findUnique({ where: { id: courseId } });
      if (!course || course.instructorId !== req.user!.id) {
        return res.status(403).json({ error: "Forbidden" });
      }
      if (course.levelId && course.levelId !== data.levelId) {
        return res.status(400).json({
          error: "Selected course does not belong to the chosen level",
        });
      }
    }

    for (const q of data.questions) {
      if (q.type === "MCQ" && (!q.options || q.options.length < 2)) {
        return res.status(400).json({
          error: "MCQ questions require at least 2 options",
        });
      }
    }

    const exam = await prisma.exam.create({
      data: {
        levelId: data.levelId,
        courseId,
        instructorId: req.user!.id,
        title: data.title,
        description: data.description ?? null,
        passage: data.passage ?? null,
        durationMin: data.durationMin,
        opensAt: data.opensAt ? new Date(data.opensAt) : null,
        closesAt: data.closesAt ? new Date(data.closesAt) : null,
        questions: {
          create: data.questions.map((q, qi) => ({
            prompt: q.prompt,
            type: q.type,
            points: q.points,
            order: qi,
            options:
              q.type === "MCQ" && q.options
                ? {
                    create: q.options.map((o) => ({
                      text: o.text,
                      isCorrect: o.isCorrect,
                    })),
                  }
                : undefined,
          })),
        },
      },
      include: {
        level: { select: { id: true, name: true } },
        course: { select: { id: true, title: true } },
        questions: {
          orderBy: { order: "asc" },
          include: { options: true },
        },
      },
    });

    const studentIds = await getActiveStudentIdsByLevel(data.levelId);
    await createNotifications({
      userIds: studentIds,
      type: "EXAM",
      title: "New exam available",
      body: `"${exam.title}" was published for your level.`,
      href: `/exams/${exam.id}`,
      excludeUserId: req.user!.id,
    });

    return res.status(201).json({ exam });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create exam" });
  }
});

const updateSchema = createSchema.extend({
  questions: z.array(questionSchema).min(1).optional(),
});

router.patch("/:examId", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const { examId } = req.params;
    const data = updateSchema.parse(req.body);

    const existing = await prisma.exam.findUnique({
      where: { id: examId },
      select: { id: true, instructorId: true, _count: { select: { attempts: true } } },
    });
    if (!existing) {
      return res.status(404).json({ error: "Not found" });
    }
    if (existing.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const level = await prisma.level.findUnique({ where: { id: data.levelId } });
    if (!level) {
      return res.status(400).json({ error: "Invalid level" });
    }

    let courseId: string | null = data.courseId ?? null;
    if (courseId) {
      const course = await prisma.course.findUnique({ where: { id: courseId } });
      if (!course || course.instructorId !== req.user!.id) {
        return res.status(403).json({ error: "Forbidden" });
      }
      if (course.levelId && course.levelId !== data.levelId) {
        return res.status(400).json({
          error: "Selected course does not belong to the chosen level",
        });
      }
    }

    const replacingQuestions = data.questions !== undefined;
    if (replacingQuestions && existing._count.attempts > 0) {
      return res.status(400).json({
        error:
          "Cannot change questions after students have started attempts. Update schedule and details only.",
      });
    }

    if (replacingQuestions) {
      for (const q of data.questions!) {
        if (q.type === "MCQ" && (!q.options || q.options.length < 2)) {
          return res.status(400).json({
            error: "MCQ questions require at least 2 options",
          });
        }
      }
    }

    const exam = await prisma.$transaction(async (tx) => {
      if (replacingQuestions) {
        await tx.examQuestion.deleteMany({ where: { examId } });
      }

      return tx.exam.update({
        where: { id: examId },
        data: {
          levelId: data.levelId,
          courseId,
          title: data.title,
          description: data.description ?? null,
          passage: data.passage ?? null,
          durationMin: data.durationMin,
          opensAt: data.opensAt ? new Date(data.opensAt) : null,
          closesAt: data.closesAt ? new Date(data.closesAt) : null,
          ...(replacingQuestions
            ? {
                questions: {
                  create: data.questions!.map((q, qi) => ({
                    prompt: q.prompt,
                    type: q.type,
                    points: q.points,
                    order: qi,
                    options:
                      q.type === "MCQ" && q.options
                        ? {
                            create: q.options.map((o) => ({
                              text: o.text,
                              isCorrect: o.isCorrect,
                            })),
                          }
                        : undefined,
                  })),
                },
              }
            : {}),
        },
        include: {
          level: { select: { id: true, name: true } },
          course: { select: { id: true, title: true } },
          questions: {
            orderBy: { order: "asc" },
            include: { options: true },
          },
        },
      });
    });

    return res.json({ exam });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update exam" });
  }
});

router.get("/attempts/:attemptId", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const { attemptId } = req.params;

    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        user: { select: { id: true, name: true, email: true } },
        exam: {
          select: {
            id: true,
            title: true,
            courseId: true,
            instructorId: true,
            questions: {
              orderBy: { order: "asc" },
              select: { id: true, points: true, type: true, prompt: true },
            },
          },
        },
        answers: {
          include: {
            question: {
              select: { id: true, prompt: true, type: true, points: true },
            },
          },
        },
      },
    });

    if (!attempt || attempt.exam.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    return res.json({ attempt });
  } catch {
    return res.status(500).json({ error: "Failed to load attempt" });
  }
});

router.patch("/attempts/:attemptId/grade", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const { attemptId } = req.params;
    const patchSchema = z.object({
      answers: z.array(
        z.object({
          answerId: z.string(),
          pointsAwarded: z.number().int().min(0),
          feedback: z.string().optional(),
        })
      ),
      release: z.boolean().optional(),
    });
    const data = patchSchema.parse(req.body);

    const attempt = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        exam: { include: { questions: true } },
        answers: true,
      },
    });

    if (!attempt || attempt.exam.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const answerIds = new Set(attempt.answers.map((a) => a.id));
    for (const a of data.answers) {
      if (!answerIds.has(a.answerId)) {
        return res.status(400).json({ error: "Invalid answer id" });
      }
    }

    await prisma.$transaction(
      data.answers.map((a) =>
        prisma.examAnswer.update({
          where: { id: a.answerId },
          data: {
            pointsAwarded: a.pointsAwarded,
            ...(a.feedback !== undefined && { feedback: a.feedback }),
          },
        })
      )
    );

    if (data.release) {
      const updatedAnswers = await prisma.examAnswer.findMany({
        where: { attemptId },
      });

      const maxScore = attempt.exam.questions.reduce((sum, q) => sum + q.points, 0);
      const score = updatedAnswers.reduce(
        (sum, a) => sum + (a.pointsAwarded ?? 0),
        0
      );

      const released = await prisma.examAttempt.update({
        where: { id: attemptId },
        data: { status: "RELEASED", score, maxScore },
        include: {
          answers: {
            include: {
              question: { select: { id: true, prompt: true, type: true, points: true } },
            },
          },
        },
      });

      await createNotifications({
        userIds: [attempt.userId],
        type: "GRADE",
        title: "Exam grade released",
        body: `Your grade for "${attempt.exam.title}" is ready: ${score}/${maxScore}.`,
        href: `/exams/${attempt.examId}`,
        excludeUserId: req.user!.id,
      });

      return res.json({ attempt: released, score, maxScore });
    }

    const updated = await prisma.examAttempt.findUnique({
      where: { id: attemptId },
      include: {
        answers: {
          include: {
            question: {
              select: { id: true, prompt: true, type: true, points: true },
            },
          },
        },
      },
    });

    return res.json({ attempt: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to grade attempt" });
  }
});

router.get("/:examId", requireAuth, async (req, res) => {
  const { examId } = req.params;

  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: {
      course: { select: { id: true, title: true } },
      level: { select: { id: true, name: true } },
      questions: {
        orderBy: { order: "asc" },
        include: { options: true },
      },
    },
  });

  if (!exam) {
    return res.status(404).json({ error: "Not found" });
  }

  const isInstructor = exam.instructorId === req.user!.id;

  if (!isInstructor) {
    if (req.user!.role !== Role.STUDENT || req.user!.levelId !== exam.levelId) {
      return res.status(403).json({ error: "Forbidden" });
    }
  }

  const payload = isInstructor ? exam : stripExamCorrect(exam);
  const examPayload = {
    ...payload,
    instructorId: exam.instructorId,
  };

  if (isInstructor) {
    const { page, limit, skip } = parsePagination(req.query, { limit: 20 });
    const where = { examId };
    const [total, attempts] = await Promise.all([
      prisma.examAttempt.count({ where }),
      prisma.examAttempt.findMany({
        where,
        orderBy: [{ submittedAt: "desc" }, { startedAt: "desc" }],
        skip,
        take: limit,
        select: {
          id: true,
          status: true,
          score: true,
          maxScore: true,
          startedAt: true,
          submittedAt: true,
          user: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    return res.json({
      exam: examPayload,
      attempts,
      pagination: paginationMeta(total, page, limit),
    });
  }

  const attempts = await prisma.examAttempt.findMany({
    where: { examId, userId: req.user!.id },
    orderBy: { startedAt: "desc" },
    include: {
      answers: {
        include: {
          question: {
            select: { id: true, prompt: true, type: true, points: true },
          },
        },
      },
    },
  });

  return res.json({
    exam: examPayload,
    attempts,
  });
});

router.post("/:examId/attempt", requireAuth, async (req, res) => {
  const { examId } = req.params;
  const exam = await getExamForStudent(
    examId,
    req.user!.id,
    req.user!.levelId
  );
  if (!exam) {
    return res.status(404).json({ error: "Not found" });
  }

  if (!isWithinWindow(exam)) {
    return res.status(403).json({ error: "Exam is not open" });
  }

  const inProgress = await prisma.examAttempt.findFirst({
    where: {
      examId,
      userId: req.user!.id,
      status: "IN_PROGRESS",
    },
  });
  if (inProgress) {
    const questions = stripExamQuestions(exam);
    return res.json({ attempt: inProgress, questions });
  }

  const attempt = await prisma.examAttempt.create({
    data: {
      userId: req.user!.id,
      examId,
      status: "IN_PROGRESS",
    },
  });

  const questions = stripExamQuestions(exam);
  return res.status(201).json({ attempt, questions });
});

const patchSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string(),
      selectedOptionId: z.string().optional(),
      shortAnswer: z.string().optional(),
    })
  ),
});

router.patch("/:examId/attempt", requireAuth, async (req, res) => {
  try {
    const { examId } = req.params;
    const { answers } = patchSchema.parse(req.body);

    const attempt = await prisma.examAttempt.findFirst({
      where: {
        examId,
        userId: req.user!.id,
        status: "IN_PROGRESS",
      },
      include: { exam: true },
    });
    if (!attempt) {
      return res.status(404).json({ error: "No active attempt" });
    }

    if (!isWithinWindow(attempt.exam)) {
      return res.status(403).json({ error: "Exam window closed" });
    }

    const elapsedMin =
      (Date.now() - attempt.startedAt.getTime()) / (1000 * 60);
    if (elapsedMin > attempt.exam.durationMin) {
      return res.status(403).json({ error: "Time expired" });
    }

    await prisma.$transaction(
      answers.map((a) =>
        prisma.examAnswer.upsert({
          where: {
            attemptId_questionId: {
              attemptId: attempt.id,
              questionId: a.questionId,
            },
          },
          create: {
            attemptId: attempt.id,
            questionId: a.questionId,
            selectedOptionId: a.selectedOptionId ?? null,
            shortAnswer: a.shortAnswer ?? null,
          },
          update: {
            selectedOptionId: a.selectedOptionId ?? null,
            shortAnswer: a.shortAnswer ?? null,
          },
        })
      )
    );

    const saved = await prisma.examAnswer.findMany({
      where: { attemptId: attempt.id },
    });

    return res.json({ answers: saved });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to save answers" });
  }
});

router.put("/:examId/attempt", requireAuth, async (req, res) => {
  const { examId } = req.params;

  const attempt = await prisma.examAttempt.findFirst({
    where: {
      examId,
      userId: req.user!.id,
      status: "IN_PROGRESS",
    },
    include: {
      exam: {
        include: {
          questions: { include: { options: true } },
        },
      },
      answers: true,
    },
  });
  if (!attempt) {
    return res.status(404).json({ error: "No active attempt" });
  }

  const maxScore = attempt.exam.questions.reduce((sum, q) => sum + q.points, 0);
  let score = 0;

  for (const question of attempt.exam.questions) {
    const answer = attempt.answers.find((a) => a.questionId === question.id);
    if (!answer) continue;

    if (question.type === "MCQ" && answer.selectedOptionId) {
      const correct = question.options.find((o) => o.isCorrect);
      if (correct && correct.id === answer.selectedOptionId) {
        const points = question.points;
        score += points;
        await prisma.examAnswer.update({
          where: { id: answer.id },
          data: { pointsAwarded: points },
        });
      } else {
        await prisma.examAnswer.update({
          where: { id: answer.id },
          data: { pointsAwarded: 0 },
        });
      }
    }
  }

  const submitted = await prisma.examAttempt.update({
    where: { id: attempt.id },
    data: {
      status: "SUBMITTED",
      submittedAt: new Date(),
      score,
      maxScore,
    },
    include: { answers: true },
  });

  await createNotifications({
    userIds: [attempt.exam.instructorId],
    type: "EXAM",
    title: "Exam submitted",
    body: `${req.user!.name} submitted "${attempt.exam.title}".`,
    href: `/exams/attempts/${attempt.id}/grade`,
    excludeUserId: req.user!.id,
  });

  return res.json({ attempt: submitted, score, maxScore });
});

export default router;
