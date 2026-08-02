import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, async (req, res) => {
  const userId = req.user!.id;

  const enrollments = await prisma.enrollment.findMany({
    where: { userId },
    select: { courseId: true },
  });
  const enrolledCourseIds = enrollments.map((e) => e.courseId);

  const taughtCourses = await prisma.course.findMany({
    where: { instructorId: userId },
    select: { id: true },
  });
  const taughtCourseIds = taughtCourses.map((c) => c.id);

  const relevantCourseIds = [...new Set([...enrolledCourseIds, ...taughtCourseIds])];

  const events = await prisma.calendarEvent.findMany({
    where: {
      OR: [
        { createdById: userId },
        ...(relevantCourseIds.length
          ? [{ courseId: { in: relevantCourseIds } }]
          : []),
      ],
    },
    include: {
      course: { select: { id: true, title: true } },
      createdBy: { select: { id: true, name: true } },
    },
    orderBy: { startsAt: "asc" },
  });

  return res.json({ events });
});

const createSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  courseId: z.string().optional(),
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const data = createSchema.parse(req.body);

    if (data.courseId) {
      const course = await prisma.course.findUnique({
        where: { id: data.courseId },
      });
      if (!course) {
        return res.status(404).json({ error: "Course not found" });
      }

      const isInstructor = course.instructorId === req.user!.id;
      const enrolled = await prisma.enrollment.findUnique({
        where: {
          userId_courseId: { userId: req.user!.id, courseId: data.courseId },
        },
      });
      if (!isInstructor && !enrolled) {
        return res.status(403).json({ error: "Forbidden" });
      }
    }

    const event = await prisma.calendarEvent.create({
      data: {
        title: data.title,
        description: data.description ?? null,
        startsAt: new Date(data.startsAt),
        endsAt: new Date(data.endsAt),
        courseId: data.courseId ?? null,
        createdById: req.user!.id,
      },
      include: {
        course: { select: { id: true, title: true } },
        createdBy: { select: { id: true, name: true } },
      },
    });

    return res.status(201).json({ event });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create event" });
  }
});

export default router;
