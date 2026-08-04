import "dotenv/config";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import path from "path";

import { createLogger, getLogFilePath } from "./lib/logger.js";
import authRouter from "./routes/auth.js";
import coursesRouter from "./routes/courses.js";
import modulesRouter from "./routes/modules.js";
import lessonsRouter from "./routes/lessons.js";
import progressRouter from "./routes/progress.js";
import quizzesRouter from "./routes/quizzes.js";
import examsRouter from "./routes/exams.js";
import messagesRouter from "./routes/messages.js";
import calendarRouter from "./routes/calendar.js";
import communityRouter from "./routes/community.js";
import dashboardRouter from "./routes/dashboard.js";
import usersRouter from "./routes/users.js";
import uploadRouter from "./routes/upload.js";
import notificationsRouter from "./routes/notifications.js";
import levelsRouter from "./routes/levels.js";
import videoAccessRouter from "./routes/video-access.js";
import cloudinaryWebhooksRouter from "./routes/cloudinary-webhooks.js";

const app = express();
const log = createLogger("server");
const PORT = Number(process.env.PORT) || 4000;
const FRONTEND_URLS = (
  process.env.FRONTEND_URL ||
  "http://localhost:3000,http://localhost:3001,http://localhost:3002"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, cb) {
      // Dev-friendly: allow any localhost / 127.0.0.1 frontend port
      const isLocalDev =
        !origin ||
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (isLocalDev || FRONTEND_URLS.includes(origin)) {
        return cb(null, true);
      }
      return cb(null, false);
    },
    credentials: true,
  })
);
app.use(express.json());
app.use(cookieParser());
app.set("trust proxy", 1);
// Block direct public access to uploaded videos — playback must go through signed/stream URLs.
app.use("/uploads", (req, res, next) => {
  if (
    req.path.toLowerCase().includes("/videos/") ||
    /\.(mp4|webm|mov|m4v|mkv)$/i.test(req.path)
  ) {
    return res.status(403).json({ error: "Forbidden" });
  }
  next();
});
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

app.use("/api/auth", authRouter);
app.use("/api/courses", coursesRouter);
app.use("/api/modules", modulesRouter);
app.use("/api/lessons", lessonsRouter);
app.use("/api/progress", progressRouter);
app.use("/api/quizzes", quizzesRouter);
app.use("/api/exams", examsRouter);
app.use("/api/messages", messagesRouter);
app.use("/api/calendar", calendarRouter);
app.use("/api/community", communityRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/users", usersRouter);
app.use("/api/upload", uploadRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/levels", levelsRouter);
app.use("/api/video-access", videoAccessRouter);
app.use("/api/webhooks/cloudinary", cloudinaryWebhooksRouter);

app.listen(PORT, () => {
  log.info("backend listening", { port: PORT, logFile: getLogFilePath() });
});
