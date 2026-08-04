import { Router } from "express";
import multer from "multer";
import { isCloudinaryConfigured, uploadBuffer } from "../lib/cloudinary.js";
import { createLogger } from "../lib/logger.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const log = createLogger("upload");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB
});

router.post(
  "/",
  requireAuth,
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        log.warn("multer rejected upload", {
          userId: req.user?.id,
          code: err.code,
          message: err.message,
          field: err.field,
        });
        return res.status(400).json({ error: err.message });
      }
      if (err) {
        log.error("multer upload error", {
          userId: req.user?.id,
          ...(err instanceof Error
            ? { errName: err.name, errMessage: err.message }
            : { errMessage: String(err) }),
        });
        return res.status(400).json({ error: "Upload failed" });
      }
      next();
    });
  },
  async (req, res) => {
    const userId = req.user!.id;
    const startedAt = Date.now();

    try {
      const file = req.file;
      const folder = String(req.query.folder || req.body?.folder || "general")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 64) || "general";

      if (!file) {
        log.warn("upload missing file", { userId, folder });
        return res.status(400).json({ error: "No file" });
      }

      const isVideo = file.mimetype.startsWith("video/");
      const isImage = file.mimetype.startsWith("image/");
      if (!isVideo && !isImage) {
        log.warn("upload rejected mime type", {
          userId,
          folder,
          mimetype: file.mimetype,
          originalname: file.originalname,
          size: file.size,
        });
        return res.status(400).json({ error: "Only image or video files are allowed" });
      }

      if (!isCloudinaryConfigured()) {
        log.error("upload service not configured", { userId, folder });
        return res.status(503).json({ error: "Upload service not configured" });
      }

      log.info("upload started", {
        userId,
        folder,
        resourceType: isVideo ? "video" : "image",
        mimetype: file.mimetype,
        originalname: file.originalname,
        sizeBytes: file.size,
      });

      try {
        const result = await uploadBuffer(
          file.buffer,
          folder,
          isVideo ? "video" : "image"
        );
        if (!result) {
          log.error("upload returned empty result", {
            userId,
            folder,
            resourceType: isVideo ? "video" : "image",
            durationMs: Date.now() - startedAt,
          });
          return res.status(500).json({ error: "Upload failed" });
        }

        log.info("upload succeeded", {
          userId,
          folder,
          resourceType: isVideo ? "video" : "image",
          publicId: result.publicId,
          delivery: isVideo ? "authenticated" : "upload",
          streamingPending: isVideo ? true : undefined,
          sizeBytes: file.size,
          durationMs: Date.now() - startedAt,
        });

        return res.json({
          url: result.url,
          publicId: result.publicId,
          provider: "cloudinary",
          // Videos are authenticated — clients must use /video-url, not this url
          delivery: isVideo ? "authenticated" : "upload",
          // ABR (HLS/DASH) eager transforms run async; poll streamingStatus on the block
          streamingStatus: isVideo ? "PENDING" : undefined,
          streamingPending: isVideo ? true : undefined,
        });
      } catch (cloudErr) {
        log.error("cloudinary upload failed", {
          userId,
          folder,
          resourceType: isVideo ? "video" : "image",
          mimetype: file.mimetype,
          originalname: file.originalname,
          sizeBytes: file.size,
          durationMs: Date.now() - startedAt,
          ...(cloudErr instanceof Error
            ? {
                errName: cloudErr.name,
                errMessage: cloudErr.message,
                errStack: cloudErr.stack,
              }
            : { errMessage: String(cloudErr) }),
        });
        return res.status(500).json({ error: "Upload failed" });
      }
    } catch (error) {
      log.error("upload error", {
        userId,
        durationMs: Date.now() - startedAt,
        ...(error instanceof Error
          ? {
              errName: error.name,
              errMessage: error.message,
              errStack: error.stack,
            }
          : { errMessage: String(error) }),
      });
      return res.status(500).json({ error: "Upload failed" });
    }
  }
);

export default router;
