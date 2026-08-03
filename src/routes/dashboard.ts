import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, async (req, res) => {
  const userId = req.user!.id;
  const isInstructor = req.user!.role === "INSTRUCTOR";

  if (isInstructor) {
    const courses = await prisma.course.findMany({
      where: { instructorId: userId },
      include: {
        _count: {
          select: { enrollments: true, modules: true, exams: true },
        },
        modules: {
          include: {
            _count: { select: { lessons: true } },
          },
        },
      },
      orderBy: { updatedAt: "desc" },
    });

    const attemptsNeedingGrading = await prisma.examAttempt.findMany({
      where: {
        status: "SUBMITTED",
        exam: { instructorId: userId },
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        exam: { select: { id: true, title: true, courseId: true } },
        answers: {
          where: {
            question: { type: "SHORT_ANSWER" },
            pointsAwarded: null,
          },
          include: {
            question: { select: { id: true, prompt: true, points: true } },
          },
        },
      },
      orderBy: { submittedAt: "desc" },
      take: 20,
    });

    const recentMessages = await prisma.message.findMany({
      where: {
        conversation: {
          members: { some: { userId } },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      include: {
        sender: { select: { id: true, name: true, image: true } },
        conversation: { select: { id: true } },
      },
    });

    const communityPosts = await prisma.communityPost.findMany({
      orderBy: { createdAt: "desc" },
      take: 5,
      include: {
        author: { select: { id: true, name: true, image: true } },
        _count: { select: { replies: true } },
      },
    });

    const upcomingExams = await prisma.exam.findMany({
      where: { instructorId: userId },
      orderBy: { opensAt: "asc" },
      take: 5,
      include: {
        course: { select: { id: true, title: true } },
        level: { select: { id: true, name: true } },
        _count: { select: { attempts: true } },
      },
    });

    return res.json({
      role: "INSTRUCTOR",
      courses,
      attemptsNeedingGrading,
      recentMessages,
      communityPosts,
      upcomingExams,
    });
  }

  const enrollments = await prisma.enrollment.findMany({
    where: { userId },
    include: {
      course: {
        include: {
          instructor: { select: { id: true, name: true, image: true } },
          modules: {
            include: {
              lessons: {
                select: {
                  id: true,
                  title: true,
                  durationMin: true,
                  progress: { where: { userId } },
                },
              },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  const quizAttempts = await prisma.quizAttempt.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 10,
    include: {
      quiz: {
        select: {
          id: true,
          title: true,
          lesson: {
            select: {
              id: true,
              title: true,
              module: {
                select: {
                  course: { select: { id: true, title: true } },
                },
              },
            },
          },
        },
      },
    },
  });

  const now = new Date();
  const upcomingExams = await prisma.exam.findMany({
    where: {
      levelId: req.user!.levelId ?? "__none__",
      OR: [{ closesAt: null }, { closesAt: { gte: now } }],
    },
    orderBy: { opensAt: "asc" },
    take: 10,
    include: {
      course: { select: { id: true, title: true } },
      level: { select: { id: true, name: true } },
      attempts: {
        where: { userId },
        select: { id: true, status: true, score: true, maxScore: true },
      },
    },
  });

  const recentMessages = await prisma.message.findMany({
    where: {
      conversation: {
        members: { some: { userId } },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 5,
    include: {
      sender: { select: { id: true, name: true, image: true } },
      conversation: { select: { id: true } },
    },
  });

  const communityPosts = await prisma.communityPost.findMany({
    orderBy: { createdAt: "desc" },
    take: 5,
    include: {
      author: { select: { id: true, name: true, image: true } },
      _count: { select: { replies: true } },
    },
  });

  const progressSummary = enrollments.map((e) => {
    const lessons = e.course.modules.flatMap((m) => m.lessons);
    const total = lessons.length;
    const completed = lessons.filter((l) => l.progress[0]?.completed).length;
    return {
      courseId: e.course.id,
      courseTitle: e.course.title,
      totalLessons: total,
      completedLessons: completed,
      percent: total > 0 ? Math.round((completed / total) * 100) : 0,
    };
  });

  return res.json({
    role: "STUDENT",
    enrollments,
    progressSummary,
    quizAttempts,
    upcomingExams,
    recentMessages,
    communityPosts,
  });
});

export default router;
