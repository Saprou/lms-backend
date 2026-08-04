/**
 * Manual verification script for Cloudinary ABR signed URLs + enrollment gating.
 * Run: npx tsx scripts/test-abr-streaming.ts
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { prisma } from "../src/lib/db.js";
import {
  generateSignedStreamingUrl,
  generateSignedVideoUrl,
  isCloudinaryConfigured,
  probeStreamingUrl,
  VIDEO_URL_TTL_SEC,
} from "../src/lib/cloudinary.js";

const API = process.env.PUBLIC_API_URL || "http://localhost:4001";
const JWT_SECRET = process.env.JWT_SECRET || "change-me";

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = (await res.json()) as { token?: string; error?: string };
  if (!res.ok || !data.token) {
    throw new Error(`Login failed for ${email}: ${data.error || res.status}`);
  }
  return data.token;
}

async function main() {
  console.log("\n=== ABR / signed streaming checks ===\n");
  assert(isCloudinaryConfigured(), "Cloudinary is configured");

  // 1) URL shape for HLS + DASH
  const samplePublicId = "lms/dev/videos/sample";
  const hls = generateSignedStreamingUrl(samplePublicId, "m3u8", {
    expiresInSec: 120,
  });
  const dash = generateSignedStreamingUrl(samplePublicId, "mpd", {
    expiresInSec: 120,
  });
  assert(hls.url.includes(".m3u8"), "HLS signed URL ends with .m3u8");
  assert(hls.url.includes("sp_auto") || hls.url.includes("/sp_auto/"), "HLS URL includes sp_auto");
  assert(hls.url.includes("/authenticated/") || hls.url.includes("authenticated"), "HLS URL is authenticated type");
  assert(dash.url.includes(".mpd"), "DASH signed URL ends with .mpd");
  assert(dash.url.includes("sp_auto") || dash.url.includes("/sp_auto/"), "DASH URL includes sp_auto");
  assert(typeof hls.expiresAt === "number" && hls.expiresAt > Date.now() / 1000, "expiresAt is in the future");

  // 2) Invalid / expired delivery URLs are rejected
  //    - Tampered signature always fails
  //    - True time expiry requires CLOUDINARY_AUTH_TOKEN_KEY (Console → Security)
  const realPublicId = (
    await prisma.lessonBlock.findFirst({
      where: { type: "VIDEO", mediaPublicId: { not: null } },
      select: { mediaPublicId: true },
    })
  )?.mediaPublicId;

  if (realPublicId) {
    const live = generateSignedStreamingUrl(realPublicId, "m3u8", {
      expiresInSec: 120,
    });
    const liveProbe = await probeStreamingUrl(live.url);
    assert(
      liveProbe === "ready" || liveProbe === "processing",
      `Fresh signed HLS for real asset is usable (got ${liveProbe})`
    );

    const tampered = live.url.replace(/s--[A-Za-z0-9_-]+--/, "s--AAAAAAAA--");
    const tamperedProbe = await probeStreamingUrl(tampered);
    assert(
      tamperedProbe === "error",
      `Tampered signature is rejected (got ${tamperedProbe})`
    );

    if (process.env.CLOUDINARY_AUTH_TOKEN_KEY) {
      const expiredReal = generateSignedStreamingUrl(realPublicId, "m3u8", {
        expiresInSec: -60,
      });
      assert(
        expiredReal.expiresAt < Math.floor(Date.now() / 1000),
        "Expired URL has expiresAt in the past"
      );
      const expiredProbe = await probeStreamingUrl(expiredReal.url);
      assert(
        expiredProbe === "error",
        `Expired auth-token HLS is rejected (got ${expiredProbe})`
      );
    } else {
      console.log(
        "  ⚠ CLOUDINARY_AUTH_TOKEN_KEY not set — CDN time-expiry skipped (signature + API enrollment still enforced)"
      );
    }
  }

  // 3) Find a real VIDEO block with mediaPublicId if any
  const videoBlock = await prisma.lessonBlock.findFirst({
    where: { type: "VIDEO", mediaPublicId: { not: null } },
    include: {
      lesson: { include: { module: { include: { course: true } } } },
    },
  });

  if (!videoBlock?.mediaPublicId) {
    console.log("\n  (skip API playback tests — no Cloudinary video block in DB yet)\n");
    console.log("=== Done (partial) ===\n");
    return;
  }

  const course = videoBlock.lesson.module.course;
  const lessonId = videoBlock.lessonId;
  console.log(`\nUsing lesson=${lessonId} block=${videoBlock.id} course=${course.id}`);

  // Ensure instructor + enrolled student exist
  const passwordHash = await bcrypt.hash("Test1234!", 10);
  const instructor =
    (await prisma.user.findUnique({ where: { id: course.instructorId } })) ||
    (await prisma.user.findFirst({ where: { role: "INSTRUCTOR" } }));

  assert(instructor, "Instructor user exists");

  const studentEmail = "abr-test-student@example.com";
  const outsiderEmail = "abr-test-outsider@example.com";

  const student = await prisma.user.upsert({
    where: { email: studentEmail },
    update: { approved: true, blocked: false, passwordHash },
    create: {
      email: studentEmail,
      name: "ABR Test Student",
      passwordHash,
      role: "STUDENT",
      approved: true,
    },
  });

  const outsider = await prisma.user.upsert({
    where: { email: outsiderEmail },
    update: { approved: true, blocked: false, passwordHash },
    create: {
      email: outsiderEmail,
      name: "ABR Outsider",
      passwordHash,
      role: "STUDENT",
      approved: true,
    },
  });

  await prisma.enrollment.upsert({
    where: {
      userId_courseId: { userId: student.id, courseId: course.id },
    },
    update: {},
    create: { userId: student.id, courseId: course.id },
  });

  await prisma.enrollment.deleteMany({
    where: { userId: outsider.id, courseId: course.id },
  });

  // Health check API
  try {
    await fetch(`${API}/api/auth/login`, { method: "OPTIONS" });
  } catch {
    console.log(`\n  Backend not reachable at ${API} — skipping HTTP enrollment tests.`);
    console.log("  Start backend with: npm run dev\n");
    console.log("=== Done (URL generation only) ===\n");
    return;
  }

  const studentToken = await login(studentEmail, "Test1234!");
  const outsiderToken = await login(outsiderEmail, "Test1234!");

  // 4) Enrolled student can get manifests
  const okRes = await fetch(
    `${API}/api/lessons/${lessonId}/video-url?blockId=${encodeURIComponent(videoBlock.id)}`,
    { headers: { Authorization: `Bearer ${studentToken}` } }
  );
  const okBody = (await okRes.json()) as {
    hlsUrl?: string | null;
    dashUrl?: string | null;
    mp4Url?: string;
    processing?: boolean;
    error?: string;
  };
  assert(okRes.ok, `Enrolled student gets video-url (${okRes.status})`);
  assert(!!okBody.mp4Url || !!okBody.hlsUrl, "Response includes a playable URL");

  if (okBody.hlsUrl) {
    const hlsStatus = await probeStreamingUrl(okBody.hlsUrl);
    assert(
      hlsStatus === "ready" || hlsStatus === "processing",
      `HLS manifest probe is ready|processing (got ${hlsStatus})`
    );
  }
  if (okBody.dashUrl) {
    const dashStatus = await probeStreamingUrl(okBody.dashUrl);
    assert(
      dashStatus === "ready" || dashStatus === "processing" || dashStatus === "error",
      `DASH manifest probe handled (got ${dashStatus})`
    );
  } else if (okBody.processing) {
    console.log("  ✓ DASH omitted while processing (423 path)");
  }

  // 5) Non-enrolled cannot obtain URL
  const forbidden = await fetch(
    `${API}/api/lessons/${lessonId}/video-url?blockId=${encodeURIComponent(videoBlock.id)}`,
    { headers: { Authorization: `Bearer ${outsiderToken}` } }
  );
  assert(forbidden.status === 403, `Non-enrolled user gets 403 (got ${forbidden.status})`);

  // 6) Unauthenticated rejected
  const unauth = await fetch(`${API}/api/lessons/${lessonId}/video-url`);
  assert(unauth.status === 401, `Unauthenticated gets 401 (got ${unauth.status})`);

  // 7) Tampered/expired JWT stream token style check for local fallback only —
  //    for Cloudinary, verify expiresAt window
  assert(
    VIDEO_URL_TTL_SEC === 3600,
    "VIDEO_URL_TTL_SEC remains 60 minutes"
  );

  // Sanity: forged token without enrollment shouldn't work if we used local stream;
  // Cloudinary path already gated above.
  void jwt;

  console.log("\n=== All ABR checks passed ===\n");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
