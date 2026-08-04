import { Router } from "express";
import multer from "multer";
import { isCloudinaryConfigured, uploadBuffer } from "../lib/cloudinary.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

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
        return res.status(400).json({ error: err.message });
      }
      if (err) {
        return res.status(400).json({ error: "Upload failed" });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      const file = req.file;
      const folder = String(req.query.folder || req.body?.folder || "general")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 64) || "general";

      if (!file) {
        return res.status(400).json({ error: "No file" });
      }

      const isVideo = file.mimetype.startsWith("video/");
      const isImage = file.mimetype.startsWith("image/");
      if (!isVideo && !isImage) {
        return res.status(400).json({ error: "Only image or video files are allowed" });
      }

      if (!isCloudinaryConfigured()) {
        return res.status(503).json({ error: "Upload service not configured" });
      }

      try {
        const result = await uploadBuffer(
          file.buffer,
          folder,
          isVideo ? "video" : "image"
        );
        if (!result) {
          return res.status(500).json({ error: "Upload failed" });
        }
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
        console.error("Cloudinary upload failed:", cloudErr);
        return res.status(500).json({ error: "Upload failed" });
      }
    } catch (error) {
      console.error("Upload error:", error);
      return res.status(500).json({ error: "Upload failed" });
    }
  }
);

export default router;
