import { Router } from "express";
import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { optionalAuth, requireAuth, requireRole } from "../middleware/auth.js";
import {
  createNotifications,
  getActiveStudentIdsByLevel,
} from "../lib/notifications.js";
import { paginationMeta, parsePagination } from "../lib/pagination.js";

const router = Router();

type DbClient = {
  user: typeof prisma.user;
  enrollment: typeof prisma.enrollment;
};

/** Enroll every student in the given level into the course (idempotent). */
async function enrollStudentsInLevel(
  courseId: string,
  levelId: string,
  db: DbClient = prisma
) {
  const students = await db.user.findMany({
    where: { role: Role.STUDENT, approved: true, blocked: false, levelId },
    select: { id: true },
  });

  if (students.length === 0) return 0;

  const result = await db.enrollment.createMany({
    data: students.map((student) => ({
      userId: student.id,
      courseId,
    })),
    skipDuplicates: true,
  });

  return result.count;
}

router.get("/", optionalAuth, async (req, res) => {
  const user = req.user;
  const { page, limit, skip } = parsePagination(req.query, { limit: 12 });

  // Students only see courses for their own level.
  // Instructors see every published course (and their own unpublished ones).
  const where =
    user?.role === Role.STUDENT
      ? {
          published: true,
          levelId: user.levelId ?? "__none__",
        }
      : user?.role === Role.INSTRUCTOR
        ? {
            OR: [
              { published: true },
              { instructorId: user.id },
            ],
          }
        : { published: true };

  const [total, courses] = await Promise.all([
    prisma.course.count({ where }),
    prisma.course.findMany({
      where,
      include: {
        instructor: { select: { id: true, name: true, image: true, bio: true } },
        level: { select: { id: true, name: true } },
        _count: { select: { enrollments: true, modules: true } },
        modules: {
          include: {
            lessons: { select: { id: true, durationMin: true } },
          },
        },
        ...(user?.role === Role.STUDENT
          ? { enrollments: { where: { userId: user.id }, select: { id: true } } }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
  ]);

  return res.json({
    courses,
    pagination: paginationMeta(total, page, limit),
  });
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

    const course = await prisma.$transaction(async (tx) => {
      const created = await tx.course.create({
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

      await enrollStudentsInLevel(created.id, data.levelId, tx);

      return created;
    });

    const studentIds = await getActiveStudentIdsByLevel(data.levelId);
    await createNotifications({
      userIds: studentIds,
      type: "COURSE",
      title: "New course available",
      body: `"${course.title}" was added for your level.`,
      href: `/courses/${course.id}`,
      excludeUserId: req.user!.id,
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
  let isEnrolled = course.enrollments.length > 0;
  const isStudent = req.user!.role === Role.STUDENT;
  const sameLevel =
    Boolean(course.levelId) && course.levelId === req.user!.levelId;

  if (!course.published && !isInstructor) {
    return res.status(404).json({ error: "Not found" });
  }

  // Students can only open courses for their own level
  if (isStudent && !sameLevel && !isInstructor) {
    return res.status(404).json({ error: "Not found" });
  }

  // Same-level students are assigned automatically; ensure enrollment exists
  if (isStudent && sameLevel && !isEnrolled && course.levelId) {
    await prisma.enrollment.createMany({
      data: [{ userId, courseId }],
      skipDuplicates: true,
    });
    const enrollment = await prisma.enrollment.findUnique({
      where: { userId_courseId: { userId, courseId } },
    });
    if (enrollment) {
      course.enrollments = [enrollment];
      isEnrolled = true;
    }
  }

  const canAccessContent = isInstructor || isEnrolled;

  // Hide media URLs unless the user is enrolled or the instructor.
  // VIDEO blocks never expose permanent URLs / public_ids to students.
  const safeCourse = {
    ...course,
    canAccessContent,
    modules: course.modules.map((mod) => ({
      ...mod,
      lessons: mod.lessons.map((lesson) => ({
        ...lesson,
        blocks: canAccessContent
          ? lesson.blocks.map((block) => {
              const streamingStatus =
                block.type === "VIDEO"
                  ? (block as { streamingStatus?: string }).streamingStatus ??
                    "NONE"
                  : undefined;
              if (block.type !== "VIDEO") {
                const {
                  mediaPublicId: _pid,
                  streamingResult: _sr,
                  ...rest
                } = block as typeof block & {
                  mediaPublicId?: string | null;
                  streamingResult?: string | null;
                };
                return rest;
              }
              const hasSecureVideo = !!(
                (block as { mediaPublicId?: string | null }).mediaPublicId ||
                (block.mediaUrl && block.mediaUrl.includes("/uploads/"))
              );
              if (isInstructor) {
                const {
                  mediaPublicId: _pid,
                  streamingResult: _sr,
                  ...rest
                } = block as typeof block & {
                  mediaPublicId?: string | null;
                  streamingResult?: string | null;
                };
                return { ...rest, hasSecureVideo, streamingStatus };
              }
              return {
                ...block,
                mediaUrl: null,
                mediaPublicId: undefined,
                streamingResult: undefined,
                hasSecureVideo,
                streamingStatus,
              };
            })
          : lesson.blocks.map((block) => ({
              ...block,
              mediaUrl: null,
              mediaPublicId: undefined,
              streamingResult: undefined,
              content: block.type === "TEXT" ? block.content : "",
              hasSecureVideo: false,
              streamingStatus: "NONE",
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

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.course.update({
        where: { id: courseId },
        data,
        include: { level: { select: { id: true, name: true } } },
      });

      const levelId = next.levelId;
      if (levelId && (data.levelId || data.published === true)) {
        await enrollStudentsInLevel(courseId, levelId, tx);
      }

      return next;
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
  if (req.user!.role === Role.INSTRUCTOR) {
    return res.status(403).json({
      error: "Instructors cannot enroll in courses",
    });
  }

  const { courseId } = req.params;

  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course || !course.published) {
    return res.status(404).json({ error: "Not found" });
  }

  if (!course.levelId || course.levelId !== req.user!.levelId) {
    return res.status(403).json({
      error: "Only students in the same level can enroll in this course",
    });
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
