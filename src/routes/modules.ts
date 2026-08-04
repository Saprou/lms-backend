import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { createLogger } from "../lib/logger.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const log = createLogger("lessons");

async function requireModuleInstructor(moduleId: string, userId: string) {
  const module_ = await prisma.module.findUnique({
    where: { id: moduleId },
    include: { course: true },
  });
  if (!module_ || module_.course.instructorId !== userId) return null;
  return module_;
}

const blockSchema = z.object({
  type: z.enum(["VIDEO", "IMAGE", "TEXT"]),
  content: z.string(),
  mediaUrl: z.string().nullable().optional(),
  mediaPublicId: z.string().nullable().optional(),
  streamingStatus: z.enum(["NONE", "PENDING", "READY", "FAILED"]).optional(),
  order: z.number().int().min(0).optional(),
});

const createSchema = z.object({
  title: z.string().min(1),
  order: z.number().int().min(0).optional(),
  durationMin: z.number().int().min(0).optional(),
  blocks: z.array(blockSchema).optional(),
});

router.post("/:moduleId/lessons", requireAuth, async (req, res) => {
  const moduleId = String(req.params.moduleId);
  const userId = req.user!.id;

  try {
    const module_ = await requireModuleInstructor(moduleId, userId);
    if (!module_) {
      log.warn("lesson create forbidden", { userId, moduleId });
      return res.status(403).json({ error: "Forbidden" });
    }

    const data = createSchema.parse(req.body);
    const blockCount = data.blocks?.length ?? 0;
    const videoBlocks =
      data.blocks?.filter((b) => b.type === "VIDEO").length ?? 0;
    const videoWithMedia =
      data.blocks?.filter(
        (b) => b.type === "VIDEO" && !!(b.mediaPublicId || b.mediaUrl)
      ).length ?? 0;

    log.info("lesson create started", {
      userId,
      moduleId,
      courseId: module_.courseId,
      title: data.title,
      blockCount,
      videoBlocks,
      videoWithMedia,
    });

    let order = data.order;
    if (order === undefined) {
      const max = await prisma.lesson.aggregate({
        where: { moduleId },
        _max: { order: true },
      });
      order = (max._max.order ?? -1) + 1;
    }

    const lesson = await prisma.lesson.create({
      data: {
        title: data.title,
        order,
        durationMin: data.durationMin ?? 0,
        moduleId,
        blocks: data.blocks?.length
          ? {
              create: data.blocks.map((b, i) => {
                const isVideo = b.type === "VIDEO";
                const publicId = isVideo ? (b.mediaPublicId ?? null) : null;
                return {
                  type: b.type,
                  content: b.content,
                  mediaUrl: b.mediaUrl ?? null,
                  mediaPublicId: publicId,
                  streamingStatus: isVideo
                    ? b.streamingStatus ??
                      (publicId ? ("PENDING" as const) : ("NONE" as const))
                    : ("NONE" as const),
                  order: b.order ?? i,
                };
              }),
            }
          : undefined,
      },
      include: { blocks: { orderBy: { order: "asc" } } },
    });

    log.info("lesson created", {
      userId,
      moduleId,
      courseId: module_.courseId,
      lessonId: lesson.id,
      title: lesson.title,
      order: lesson.order,
      blockCount: lesson.blocks.length,
      blocks: lesson.blocks.map((b) => ({
        id: b.id,
        type: b.type,
        hasMediaUrl: !!b.mediaUrl,
        hasPublicId: !!b.mediaPublicId,
        streamingStatus: b.streamingStatus,
      })),
    });

    return res.status(201).json({ lesson });
  } catch (error) {
    if (error instanceof z.ZodError) {
      log.warn("lesson create validation failed", {
        userId,
        moduleId,
        issues: error.issues,
      });
      return res.status(400).json({ error: error.issues });
    }
    log.error("lesson create failed", {
      userId,
      moduleId,
      ...(error instanceof Error
        ? { errName: error.name, errMessage: error.message, errStack: error.stack }
        : { errMessage: String(error) }),
    });
    return res.status(500).json({ error: "Failed to create lesson" });
  }
});

const patchSchema = z.object({
  lessons: z.array(
    z.object({
      id: z.string(),
      order: z.number().int().min(0),
      title: z.string().min(1).optional(),
    })
  ),
});

router.patch("/:moduleId/lessons", requireAuth, async (req, res) => {
  try {
    const { moduleId } = req.params;
    const module_ = await requireModuleInstructor(moduleId, req.user!.id);
    if (!module_) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { lessons } = patchSchema.parse(req.body);

    const lessonIds = lessons.map((l) => l.id);
    const owned = await prisma.lesson.findMany({
      where: { id: { in: lessonIds }, moduleId },
    });
    if (owned.length !== lessons.length) {
      return res.status(400).json({ error: "Invalid lesson ids" });
    }

    await prisma.$transaction(
      lessons.map((l) =>
        prisma.lesson.update({
          where: { id: l.id },
          data: { order: l.order, ...(l.title !== undefined && { title: l.title }) },
        })
      )
    );

    const updated = await prisma.lesson.findMany({
      where: { moduleId },
      orderBy: { order: "asc" },
    });

    return res.json({ lessons: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to update lessons" });
  }
});

export default router;
