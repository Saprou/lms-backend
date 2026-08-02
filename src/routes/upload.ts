import { Router } from "express";
import multer from "multer";
import { writeFile, mkdir } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { isCloudinaryConfigured, uploadBuffer } from "../lib/cloudinary.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const upload = multer({ storage: multer.memoryStorage() });

router.post("/", requireAuth, upload.single("file"), async (req, res) => {
  const file = req.file;
  const folder = String(req.query.folder || req.body.folder || "general");

  if (!file) {
    return res.status(400).json({ error: "No file" });
  }

  const bytes = file.buffer;
  const isVideo = file.mimetype.startsWith("video/");

  if (isCloudinaryConfigured()) {
    const result = await uploadBuffer(
      bytes,
      folder,
      isVideo ? "video" : "image"
    );
    if (result) {
      return res.json({ url: result.url, provider: "cloudinary" });
    }
  }

  const uploadsDir = path.join(process.cwd(), "uploads", folder);
  await mkdir(uploadsDir, { recursive: true });
  const ext = path.extname(file.originalname) || (isVideo ? ".mp4" : ".bin");
  const filename = `${randomUUID()}${ext}`;
  await writeFile(path.join(uploadsDir, filename), bytes);
  return res.json({
    url: `/uploads/${folder}/${filename}`,
    provider: "local",
  });
});

export default router;
