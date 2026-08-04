import { prisma } from "./db.js";
import { createLogger } from "./logger.js";

const logger = createLogger("video-access");

const ANOMALY_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const ANOMALY_IP_THRESHOLD = 3;

export function clientIp(req: {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  ip?: string;
}): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0]!.trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(",")[0]!.trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

/**
 * Persist a video-url access event and flag if the same student
 * hit from 3+ distinct IPs within the last 10 minutes.
 */
export async function logVideoAccess(params: {
  userId: string;
  lessonId: string;
  courseId: string;
  blockId?: string | null;
  ipAddress: string;
  userAgent?: string | null;
}) {
  const since = new Date(Date.now() - ANOMALY_WINDOW_MS);

  const recent = await prisma.videoAccessLog.findMany({
    where: {
      userId: params.userId,
      createdAt: { gte: since },
    },
    select: { ipAddress: true },
  });

  const distinctIps = new Set(recent.map((r) => r.ipAddress));
  distinctIps.add(params.ipAddress);
  const suspicious = distinctIps.size >= ANOMALY_IP_THRESHOLD;

  const accessLog = await prisma.videoAccessLog.create({
    data: {
      userId: params.userId,
      lessonId: params.lessonId,
      courseId: params.courseId,
      blockId: params.blockId ?? null,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent?.slice(0, 2000) ?? null,
      suspicious,
    },
  });

  if (suspicious) {
    logger.warn("suspicious multi-IP playback pattern", {
      userId: params.userId,
      lessonId: params.lessonId,
      courseId: params.courseId,
      ips: [...distinctIps],
    });
  }

  return accessLog;
}
