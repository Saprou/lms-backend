import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { parsePagination } from "../lib/pagination.js";

const router = Router();

/**
 * Instructor view of suspicious video-access patterns.
 * Flags are set when a student requests video URLs from 3+ IPs in 10 minutes.
 */
router.get(
  "/suspicious",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    try {
      const { skip, limit, page } = parsePagination(req.query);

      // Only logs for courses this instructor owns
      const ownedCourses = await prisma.course.findMany({
        where: { instructorId: req.user!.id },
        select: { id: true },
      });
      const courseIds = ownedCourses.map((c) => c.id);

      if (courseIds.length === 0) {
        return res.json({
          logs: [],
          pagination: { page, pageSize: limit, total: 0, totalPages: 0 },
        });
      }

      const where = {
        suspicious: true,
        courseId: { in: courseIds },
      };

      const [total, logs] = await Promise.all([
        prisma.videoAccessLog.count({ where }),
        prisma.videoAccessLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
          include: {
            user: {
              select: { id: true, name: true, email: true },
            },
          },
        }),
      ]);

      // Enrich with course/lesson titles
      const lessonIds = [...new Set(logs.map((l) => l.lessonId))];
      const lessons = await prisma.lesson.findMany({
        where: { id: { in: lessonIds } },
        select: {
          id: true,
          title: true,
          module: {
            select: {
              course: { select: { id: true, title: true } },
            },
          },
        },
      });
      const lessonMap = new Map(lessons.map((l) => [l.id, l]));

      return res.json({
        logs: logs.map((log) => {
          const lesson = lessonMap.get(log.lessonId);
          return {
            id: log.id,
            createdAt: log.createdAt,
            ipAddress: log.ipAddress,
            userAgent: log.userAgent,
            suspicious: log.suspicious,
            student: log.user,
            lessonId: log.lessonId,
            lessonTitle: lesson?.title ?? null,
            courseId: log.courseId,
            courseTitle: lesson?.module.course.title ?? null,
            blockId: log.blockId,
          };
        }),
        pagination: {
          page,
          pageSize: limit,
          total,
          totalPages: Math.ceil(total / limit) || 0,
        },
      });
    } catch (error) {
      console.error("video-access suspicious error:", error);
      return res.status(500).json({ error: "Failed to load access logs" });
    }
  }
);

/**
 * Recent access logs for a course (instructor of that course only).
 */
router.get(
  "/course/:courseId",
  requireAuth,
  requireRole("INSTRUCTOR"),
  async (req, res) => {
    try {
      const { courseId: courseIdParam } = req.params;
      const courseId = String(courseIdParam);
      const course = await prisma.course.findUnique({
        where: { id: courseId },
        select: { instructorId: true },
      });
      if (!course || course.instructorId !== req.user!.id) {
        return res.status(403).json({ error: "Forbidden" });
      }

      const { skip, limit, page } = parsePagination(req.query);
      const suspiciousOnly = req.query.suspicious === "true";

      const where = {
        courseId,
        ...(suspiciousOnly ? { suspicious: true } : {}),
      };

      const [total, logs] = await Promise.all([
        prisma.videoAccessLog.count({ where }),
        prisma.videoAccessLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          skip,
          take: limit,
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
        }),
      ]);

      return res.json({
        logs,
        pagination: {
          page,
          pageSize: limit,
          total,
          totalPages: Math.ceil(total / limit) || 0,
        },
      });
    } catch (error) {
      console.error("video-access course logs error:", error);
      return res.status(500).json({ error: "Failed to load access logs" });
    }
  }
);

export default router;
