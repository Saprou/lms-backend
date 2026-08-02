import { Router } from "express";
import multer from "multer";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { isCloudinaryConfigured, uploadBuffer } from "../lib/cloudinary.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB
});

async function saveLocally(
  file: Express.Multer.File,
  folder: string,
  req: { protocol: string; get: (h: string) => string | undefined }
) {
  const uploadsDir = path.join(process.cwd(), "uploads", folder);
  await mkdir(uploadsDir, { recursive: true });
  const isVideo = file.mimetype.startsWith("video/");
  const ext = path.extname(file.originalname) || (isVideo ? ".mp4" : ".jpg");
  const filename = `${randomUUID()}${ext}`;
  await writeFile(path.join(uploadsDir, filename), file.buffer);

  const base =
    process.env.PUBLIC_API_URL || `${req.protocol}://${req.get("host")}`;
  return {
    url: `${base}/uploads/${folder}/${filename}`,
    provider: "local" as const,
  };
}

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

      if (isCloudinaryConfigured()) {
        try {
          const result = await uploadBuffer(
            file.buffer,
            folder,
            isVideo ? "video" : "image"
          );
          if (result) {
            return res.json({ url: result.url, provider: "cloudinary" });
          }
        } catch (cloudErr) {
          console.error("Cloudinary upload failed, falling back to local:", cloudErr);
        }
      }

      const local = await saveLocally(file, folder, req);
      return res.json(local);
    } catch (error) {
      console.error("Upload error:", error);
      return res.status(500).json({ error: "Upload failed" });
    }
  }
);

export default router;
