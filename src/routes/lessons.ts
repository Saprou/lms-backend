import { Router } from "express";
import jwt from "jsonwebtoken";
import { createReadStream, existsSync } from "fs";
import path from "path";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import {
  generateSignedStreamingUrl,
  generateSignedVideoUrl,
  isCloudinaryConfigured,
  probeStreamingUrl,
  VIDEO_URL_TTL_SEC,
} from "../lib/cloudinary.js";
import { createLogger } from "../lib/logger.js";
import { clientIp, logVideoAccess } from "../lib/video-access.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const log = createLogger("lessons");
const JWT_SECRET = process.env.JWT_SECRET || "change-me";

async function getLessonWithCourse(lessonId: string) {
  return prisma.lesson.findUnique({
    where: { id: lessonId },
    include: {
      module: { include: { course: true } },
      blocks: { orderBy: { order: "asc" } },
    },
  });
}

type LessonAccessOk = {
  ok: true;
  lesson: NonNullable<Awaited<ReturnType<typeof getLessonWithCourse>>>;
  course: NonNullable<Awaited<ReturnType<typeof getLessonWithCourse>>>["module"]["course"];
  isInstructor: boolean;
};

type LessonAccessErr = { ok: false; error: string; status: number };

async function assertLessonVideoAccess(
  userId: string,
  lessonId: string
): Promise<LessonAccessOk | LessonAccessErr> {
  const lesson = await getLessonWithCourse(lessonId);
  if (!lesson) return { ok: false, error: "Not found", status: 404 };

  const { course } = lesson.module;
  const isInstructor = userId === course.instructorId;

  if (!isInstructor) {
    const enrolled = await prisma.enrollment.findUnique({
      where: {
        userId_courseId: { userId, courseId: course.id },
      },
    });
    if (!enrolled) {
      return { ok: false, error: "Forbidden", status: 403 };
    }
  }

  return { ok: true, lesson, course, isInstructor };
}

/** Strip secrets from VIDEO blocks for non-instructors. */
export function sanitizeBlocksForViewer<
  T extends {
    type: string;
    mediaUrl: string | null;
    mediaPublicId?: string | null;
    streamingStatus?: string;
    streamingResult?: string | null;
    streamingReadyAt?: Date | null;
  },
>(blocks: T[], isInstructor: boolean) {
  return blocks.map((block) => {
    const streamingStatus =
      block.type === "VIDEO" ? (block.streamingStatus ?? "NONE") : undefined;

    if (block.type !== "VIDEO") {
      const {
        mediaPublicId: _pid,
        streamingResult: _sr,
        streamingReadyAt: _sra,
        streamingStatus: _ss,
        ...rest
      } = block as T & {
        mediaPublicId?: string | null;
        streamingResult?: string | null;
        streamingReadyAt?: Date | null;
        streamingStatus?: string;
      };
      return rest;
    }

    const hasSecureVideo = !!(
      block.mediaPublicId ||
      (block.mediaUrl && block.mediaUrl.includes("/uploads/"))
    );

    if (isInstructor) {
      const {
        mediaPublicId: _pid,
        streamingResult: _sr,
        ...rest
      } = block as T & {
        mediaPublicId?: string | null;
        streamingResult?: string | null;
      };
      return {
        ...rest,
        hasSecureVideo,
        streamingStatus,
        streamingReadyAt: block.streamingReadyAt ?? null,
      };
    }

    return {
      ...block,
      mediaUrl: null,
      mediaPublicId: undefined,
      streamingResult: undefined,
      hasSecureVideo,
      streamingStatus,
      streamingReadyAt: block.streamingReadyAt ?? null,
    };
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
  const lessonId = String(req.params.lessonId);

  const access = await assertLessonVideoAccess(req.user!.id, lessonId);
  if (!access.ok) {
    return res.status(access.status).json({ error: access.error });
  }

  const { isInstructor } = access;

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

  const safeBlocks = sanitizeBlocksForViewer(lesson.blocks, isInstructor);
  const payload = {
    ...lesson,
    blocks: safeBlocks,
    quizzes: isInstructor
      ? lesson.quizzes
      : lesson.quizzes.map(stripQuizCorrect),
  };

  return res.json({ lesson: payload });
});

/**
 * Issue short-lived playback URLs for a lesson video (progressive MP4 + ABR manifests).
 * Auth + enrollment required. Returns only signed URLs — never public_id.
 */
router.get("/:lessonId/video-url", requireAuth, async (req, res) => {
  try {
    const lessonId = String(req.params.lessonId);
    const blockId =
      typeof req.query.blockId === "string" ? req.query.blockId : undefined;

    const access = await assertLessonVideoAccess(req.user!.id, lessonId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const { lesson, course } = access;

    const videoBlocks = lesson.blocks.filter((b) => b.type === "VIDEO");
    const block = blockId
      ? videoBlocks.find((b) => b.id === blockId)
      : videoBlocks[0];

    if (!block) {
      return res.status(404).json({ error: "Video block not found" });
    }

    const watermarkText = `${req.user!.name} · ${req.user!.id.slice(0, 8)}`;
    const ip = clientIp(req);
    const ua = req.headers["user-agent"] ?? null;

    await logVideoAccess({
      userId: req.user!.id,
      lessonId,
      courseId: course.id,
      blockId: block.id,
      ipAddress: ip,
      userAgent: typeof ua === "string" ? ua : null,
    });

    // Prefer Cloudinary authenticated signed URLs (MP4 + HLS + DASH)
    if (block.mediaPublicId && isCloudinaryConfigured()) {
      const { url: mp4Url, expiresAt } = generateSignedVideoUrl(
        block.mediaPublicId,
        {
          watermarkText,
          expiresInSec: VIDEO_URL_TTL_SEC,
        }
      );

      let streamingStatus = block.streamingStatus;
      let hlsUrl: string | null = null;
      let dashUrl: string | null = null;
      let dashProcessing = false;
      let preferredFormat: "hls" | "dash" | "mp4" = "mp4";

      const wantsAbr =
        streamingStatus === "READY" ||
        streamingStatus === "PENDING" ||
        streamingStatus === "NONE";

      if (wantsAbr) {
        const hls = generateSignedStreamingUrl(block.mediaPublicId, "m3u8", {
          expiresInSec: VIDEO_URL_TTL_SEC,
        });
        const dash = generateSignedStreamingUrl(block.mediaPublicId, "mpd", {
          expiresInSec: VIDEO_URL_TTL_SEC,
        });

        // Probe when not yet marked READY — DASH often returns 423 while processing
        if (streamingStatus !== "READY") {
          const [hlsProbe, dashProbe] = await Promise.all([
            probeStreamingUrl(hls.url),
            probeStreamingUrl(dash.url),
          ]);

          if (hlsProbe === "ready" || dashProbe === "ready") {
            streamingStatus = "READY";
            await prisma.lessonBlock.update({
              where: { id: block.id },
              data: {
                streamingStatus: "READY",
                streamingReadyAt: new Date(),
                streamingResult: JSON.stringify({
                  probedAt: new Date().toISOString(),
                  hls: hlsProbe,
                  dash: dashProbe,
                }),
              },
            });
          } else if (
            hlsProbe === "processing" ||
            dashProbe === "processing" ||
            streamingStatus === "PENDING"
          ) {
            streamingStatus = "PENDING";
            dashProcessing = dashProbe === "processing";
          }
        }

        if (streamingStatus === "READY") {
          const dashProbe = await probeStreamingUrl(dash.url);

          hlsUrl = hls.url;
          if (dashProbe === "processing") {
            dashProcessing = true;
            dashUrl = null;
          } else {
            dashUrl = dash.url;
          }

          preferredFormat = "hls";
        }
      }

      const processing =
        streamingStatus === "PENDING" || (dashProcessing && !hlsUrl);

      return res.json({
        url: mp4Url,
        mp4Url,
        hlsUrl,
        dashUrl,
        format: preferredFormat,
        sources: {
          mp4: mp4Url,
          hls: hlsUrl,
          dash: dashUrl,
        },
        streamingStatus:
          streamingStatus === "READY"
            ? "READY"
            : streamingStatus === "FAILED"
              ? "FAILED"
              : streamingStatus === "PENDING"
                ? "PENDING"
                : "NONE",
        processing,
        processingMessage: processing
          ? "Video is still processing for adaptive streaming. Try again shortly."
          : null,
        dashProcessing,
        watermarkText,
        expiresAt,
        expiresInSec: VIDEO_URL_TTL_SEC,
        blockId: block.id,
      });
    }

    // Local /uploads fallback: short-lived stream token (no permanent public URL)
    if (block.mediaUrl && block.mediaUrl.includes("/uploads/")) {
      const expiresAt = Math.floor(Date.now() / 1000) + VIDEO_URL_TTL_SEC;
      const streamToken = jwt.sign(
        {
          purpose: "video-stream",
          userId: req.user!.id,
          lessonId,
          blockId: block.id,
        },
        JWT_SECRET,
        { expiresIn: VIDEO_URL_TTL_SEC }
      );

      const base =
        process.env.PUBLIC_API_URL ||
        `${req.protocol}://${req.get("host")}`;
      const url = `${base}/api/lessons/${lessonId}/video-stream?blockId=${encodeURIComponent(block.id)}&token=${encodeURIComponent(streamToken)}`;

      return res.json({
        url,
        mp4Url: url,
        hlsUrl: null,
        dashUrl: null,
        format: "mp4" as const,
        sources: { mp4: url, hls: null, dash: null },
        streamingStatus: "NONE",
        processing: false,
        processingMessage: null,
        dashProcessing: false,
        watermarkText,
        expiresAt,
        expiresInSec: VIDEO_URL_TTL_SEC,
        blockId: block.id,
      });
    }

    return res.status(503).json({
      error:
        "Secure video delivery is unavailable for this lesson. Re-upload the video via Cloudinary.",
    });
  } catch (error) {
    log.error("video-url error", error);
    return res.status(500).json({ error: "Failed to issue video URL" });
  }
});

/**
 * Stream a local upload using a short-lived token from /video-url.
 * Does not accept session cookies alone for cross-origin <video> tags.
 */
router.get("/:lessonId/video-stream", async (req, res) => {
  try {
    const lessonId = String(req.params.lessonId);
    const blockId =
      typeof req.query.blockId === "string" ? req.query.blockId : null;
    const token = typeof req.query.token === "string" ? req.query.token : null;

    if (!blockId || !token) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    let payload: {
      purpose?: string;
      userId?: string;
      lessonId?: string;
      blockId?: string;
    };
    try {
      payload = jwt.verify(token, JWT_SECRET) as typeof payload;
    } catch {
      return res.status(401).json({ error: "Token expired or invalid" });
    }

    if (
      payload.purpose !== "video-stream" ||
      payload.lessonId !== lessonId ||
      payload.blockId !== blockId ||
      !payload.userId
    ) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const access = await assertLessonVideoAccess(payload.userId, lessonId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const { lesson } = access;
    const block = lesson.blocks.find((b) => b.id === blockId && b.type === "VIDEO");
    if (!block?.mediaUrl || !block.mediaUrl.includes("/uploads/")) {
      return res.status(404).json({ error: "Not found" });
    }

    const marker = "/uploads/";
    const rel = block.mediaUrl.slice(block.mediaUrl.indexOf(marker) + marker.length);
    const uploadsRoot = path.resolve(process.cwd(), "uploads");
    const filePath = path.resolve(uploadsRoot, rel);
    if (!filePath.startsWith(uploadsRoot + path.sep) && filePath !== uploadsRoot) {
      return res.status(404).json({ error: "Not found" });
    }
    if (!existsSync(filePath)) {
      return res.status(404).json({ error: "Not found" });
    }

    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Disposition", "inline");
    createReadStream(filePath).pipe(res);
  } catch (error) {
    log.error("video-stream error", error);
    return res.status(500).json({ error: "Stream failed" });
  }
});

const blockSchema = z.object({
  type: z.enum(["VIDEO", "IMAGE", "TEXT"]),
  content: z.string(),
  mediaUrl: z.string().nullable().optional(),
  mediaPublicId: z.string().nullable().optional(),
  streamingStatus: z.enum(["NONE", "PENDING", "READY", "FAILED"]).optional(),
  order: z.number().int().min(0).optional(),
});

const patchSchema = z.object({
  title: z.string().min(1).optional(),
  durationMin: z.number().int().min(0).optional(),
  blocks: z.array(blockSchema).optional(),
});

router.patch("/:lessonId", requireAuth, async (req, res) => {
  const lessonId = String(req.params.lessonId);
  const userId = req.user!.id;

  try {
    const lessonMeta = await prisma.lesson.findUnique({
      where: { id: lessonId },
      include: { module: { include: { course: true } } },
    });
    if (!lessonMeta || lessonMeta.module.course.instructorId !== userId) {
      log.warn("lesson update forbidden", { userId, lessonId });
      return res.status(403).json({ error: "Forbidden" });
    }

    const data = patchSchema.parse(req.body);
    const updatingBlocks = data.blocks !== undefined;
    const videoWithMedia =
      data.blocks?.filter(
        (b) => b.type === "VIDEO" && !!(b.mediaPublicId || b.mediaUrl)
      ).length ?? 0;

    log.info("lesson update started", {
      userId,
      lessonId,
      moduleId: lessonMeta.moduleId,
      courseId: lessonMeta.module.courseId,
      title: data.title ?? lessonMeta.title,
      updatingBlocks,
      blockCount: data.blocks?.length,
      videoWithMedia,
    });

    if (updatingBlocks) {
      await prisma.lessonBlock.deleteMany({ where: { lessonId } });
    }

    const lesson = await prisma.lesson.update({
      where: { id: lessonId },
      data: {
        ...(data.title !== undefined && { title: data.title }),
        ...(data.durationMin !== undefined && { durationMin: data.durationMin }),
        ...(data.blocks !== undefined && {
          blocks: {
            create: data.blocks.map((b, i) => {
              const isVideo = b.type === "VIDEO";
              const publicId = isVideo ? (b.mediaPublicId ?? null) : null;
              const streamingStatus = isVideo
                ? b.streamingStatus ??
                  (publicId ? ("PENDING" as const) : ("NONE" as const))
                : ("NONE" as const);

              return {
                type: b.type,
                content: b.content,
                mediaUrl: b.mediaUrl ?? null,
                mediaPublicId: publicId,
                streamingStatus,
                order: b.order ?? i,
              };
            }),
          },
        }),
      },
      include: {
        blocks: { orderBy: { order: "asc" } },
        module: { include: { course: { select: { id: true, title: true } } } },
      },
    });

    log.info("lesson updated", {
      userId,
      lessonId: lesson.id,
      courseId: lesson.module.course.id,
      title: lesson.title,
      blockCount: lesson.blocks.length,
      blocks: lesson.blocks.map((b) => ({
        id: b.id,
        type: b.type,
        hasMediaUrl: !!b.mediaUrl,
        hasPublicId: !!b.mediaPublicId,
        streamingStatus: b.streamingStatus,
      })),
    });

    return res.json({
      lesson: {
        ...lesson,
        blocks: sanitizeBlocksForViewer(lesson.blocks, true),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      log.warn("lesson update validation failed", {
        userId,
        lessonId,
        issues: error.issues,
      });
      return res.status(400).json({ error: error.issues });
    }
    log.error("lesson update failed", {
      userId,
      lessonId,
      ...(error instanceof Error
        ? { errName: error.name, errMessage: error.message, errStack: error.stack }
        : { errMessage: String(error) }),
    });
    return res.status(500).json({ error: "Failed to update lesson" });
  }
});

export default router;
