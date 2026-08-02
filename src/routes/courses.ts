import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";

const router = Router();

router.get("/", async (_req, res) => {
  const courses = await prisma.course.findMany({
    where: { published: true },
    include: {
      instructor: { select: { id: true, name: true, image: true, bio: true } },
      level: { select: { id: true, name: true } },
      _count: { select: { enrollments: true, modules: true } },
      modules: {
        include: {
          lessons: { select: { id: true, durationMin: true } },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });
  return res.json({ courses });
});

const createSchema = z.object({
  title: z.string().min(2),
  description: z.string().min(10),
  coverUrl: z.string().optional().nullable(),
  published: z.boolean().optional(),
  levelId: z.string().min(1),
});

router.post("/", requireAuth, requireRole("INSTRUCTOR"), async (req, res) => {
  try {
    const data = createSchema.parse(req.body);

    const level = await prisma.level.findUnique({ where: { id: data.levelId } });
    if (!level) {
      return res.status(400).json({ error: "Invalid level" });
    }

    const course = await prisma.course.create({
      data: {
        title: data.title,
        description: data.description,
        coverUrl: data.coverUrl || null,
        published: data.published ?? false,
        instructorId: req.user!.id,
        levelId: data.levelId,
      },
      include: {
        level: { select: { id: true, name: true } },
      },
    });
    return res.status(201).json({ course });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create course" });
  }
});

router.get("/:courseId", requireAuth, async (req, res) => {
  const { courseId } = req.params;
  const userId = req.user!.id;

  const course = await prisma.course.findUnique({
    where: { id: courseId },
    include: {
      instructor: { select: { id: true, name: true, image: true, bio: true } },
      level: { select: { id: true, name: true, description: true } },
      modules: {
        orderBy: { order: "asc" },
        include: {
          lessons: {
            orderBy: { order: "asc" },
            include: {
              blocks: { orderBy: { order: "asc" } },
              quizzes: { select: { id: true, title: true } },
              progress: { where: { userId } },
            },
          },
        },
      },
      exams: {
        select: {
          id: true,
          title: true,
          opensAt: true,
          closesAt: true,
          durationMin: true,
        },
      },
      _count: { select: { enrollments: true } },
      enrollments: { where: { userId } },
    },
  });

  if (!course) {
    return res.status(404).json({ error: "Not found" });
  }

  const isInstructor = course.instructorId === userId;
  const isEnrolled = course.enrollments.length > 0;

  if (!course.published && !isInstructor) {
    return res.status(404).json({ error: "Not found" });
  }

  const canAccessContent = isInstructor || isEnrolled;

  // Hide media URLs unless the user is enrolled or the instructor
  const safeCourse = {
    ...course,
    canAccessContent,
    modules: course.modules.map((mod) => ({
      ...mod,
      lessons: mod.lessons.map((lesson) => ({
        ...lesson,
        blocks: canAccessContent
          ? lesson.blocks
          : lesson.blocks.map((block) => ({
              ...block,
              mediaUrl: null,
              content:
                block.type === "TEXT"
                  ? block.content
                  : "",
            })),
        quizzes: canAccessContent ? lesson.quizzes : [],
      })),
    })),
  };

  return res.json({ course: safeCourse });
});

const patchSchema = z.object({
  title: z.string().min(2).optional(),
  description: z.string().min(10).optional(),
  coverUrl: z.string().nullable().optional(),
  published: z.boolean().optional(),
  levelId: z.string().min(1).optional(),
});

router.patch("/:courseId", requireAuth, async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await prisma.course.findUnique({ where: { id: courseId } });
    if (!course || course.instructorId !== req.user!.id) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const data = patchSchema.parse(req.body);
    if (data.levelId) {
      const level = await prisma.level.findUnique({ where: { id: data.levelId } });
      if (!level) {
        return res.status(400).json({ error: "Invalid level" });
      }
    }

    const updated = await prisma.course.update({
      where: { id: courseId },
      data,
      include: { level: { select: { id: true, name: true } } },
    });
    return res.json({ course: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update course" });
  }
});

router.post("/:courseId/enroll", requireAuth, async (req, res) => {
  if (req.user!.role === "INSTRUCTOR") {
    return res.status(403).json({
      error: "Instructors cannot enroll in courses",
    });
  }

  const { courseId } = req.params;

  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course || !course.published) {
    return res.status(404).json({ error: "Not found" });
  }

  const existing = await prisma.enrollment.findUnique({
    where: {
      userId_courseId: { userId: req.user!.id, courseId },
    },
  });

  if (existing) {
    return res.json({ enrollment: existing });
  }

  const enrollment = await prisma.enrollment.create({
    data: { userId: req.user!.id, courseId },
  });

  return res.status(201).json({ enrollment });
});

async function requireCourseInstructor(courseId: string, userId: string) {
  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course || course.instructorId !== userId) return null;
  return course;
}

const moduleCreateSchema = z.object({
  title: z.string().min(1),
  order: z.number().int().min(0).optional(),
});

router.post("/:courseId/modules", requireAuth, async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await requireCourseInstructor(courseId, req.user!.id);
    if (!course) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const data = moduleCreateSchema.parse(req.body);

    let order = data.order;
    if (order === undefined) {
      const max = await prisma.module.aggregate({
        where: { courseId },
        _max: { order: true },
      });
      order = (max._max.order ?? -1) + 1;
    }

    const module_ = await prisma.module.create({
      data: { title: data.title, order, courseId },
    });

    return res.status(201).json({ module: module_ });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create module" });
  }
});

const modulePatchSchema = z.object({
  modules: z.array(
    z.object({
      id: z.string(),
      order: z.number().int().min(0),
      title: z.string().min(1).optional(),
    })
  ),
});

router.patch("/:courseId/modules", requireAuth, async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await requireCourseInstructor(courseId, req.user!.id);
    if (!course) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { modules } = modulePatchSchema.parse(req.body);

    const moduleIds = modules.map((m) => m.id);
    const owned = await prisma.module.findMany({
      where: { id: { in: moduleIds }, courseId },
    });
    if (owned.length !== modules.length) {
      return res.status(400).json({ error: "Invalid module ids" });
    }

    await prisma.$transaction(
      modules.map((m) =>
        prisma.module.update({
          where: { id: m.id },
          data: { order: m.order, ...(m.title !== undefined && { title: m.title }) },
        })
      )
    );

    const updated = await prisma.module.findMany({
      where: { courseId },
      orderBy: { order: "asc" },
    });

    return res.json({ modules: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update modules" });
  }
});

export default router;
