import { v2 as cloudinary } from "cloudinary";
import { createLogger } from "./logger.js";

const log = createLogger("cloudinary");

const configured =
  !!process.env.CLOUDINARY_CLOUD_NAME &&
  !!process.env.CLOUDINARY_API_KEY &&
  !!process.env.CLOUDINARY_API_SECRET;

if (configured) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

export function isCloudinaryConfigured() {
  return configured;
}

const VIDEO_URL_TTL_SEC = 60 * 60; // 60 minutes

/** Eager transforms requested for every lesson video upload. */
export const VIDEO_STREAMING_EAGER = [
  { streaming_profile: "auto", format: "m3u8" },
  { streaming_profile: "auto", format: "mpd" },
] as const;

export type StreamingFormat = "m3u8" | "mpd";

export type UploadBufferResult = {
  url: string;
  publicId: string;
  /** Present for videos: ABR eager job was queued (eager_async). */
  streamingPending?: boolean;
  eager?: unknown;
};

function eagerNotificationUrl(): string | undefined {
  const base = process.env.PUBLIC_API_URL?.replace(/\/$/, "");
  const token = process.env.CLOUDINARY_WEBHOOK_TOKEN;
  if (!base || !token) return undefined;
  return `${base}/api/webhooks/cloudinary/eager?token=${encodeURIComponent(token)}`;
}

/** Auth-token key from Cloudinary Console → Settings → Security (enables true URL TTL). */
function authTokenKey(): string | undefined {
  const key = process.env.CLOUDINARY_AUTH_TOKEN_KEY?.trim();
  return key || undefined;
}

function deliveryAuthOptions(expiresAt: number) {
  const key = authTokenKey();
  if (key) {
    return {
      sign_url: true as const,
      auth_token: {
        key,
        expiration: expiresAt,
      },
    };
  }
  // Signature-only: authenticates the URL. Node SDK ignores expires_at on delivery URLs.
  // Set CLOUDINARY_AUTH_TOKEN_KEY for real CDN-level expiry.
  return { sign_url: true as const };
}

export async function uploadBuffer(
  buffer: Buffer,
  folder: string,
  resourceType: "image" | "video" | "auto" = "auto"
): Promise<UploadBufferResult | null> {
  if (!configured) {
    log.warn("uploadBuffer skipped — Cloudinary not configured", {
      folder,
      resourceType,
      sizeBytes: buffer.length,
    });
    return null;
  }

  const isVideo = resourceType === "video";
  const notificationUrl = isVideo ? eagerNotificationUrl() : undefined;
  const cloudFolder = `lms/${process.env.APP_NAME}/${folder}`;
  const startedAt = Date.now();

  log.debug("uploadBuffer starting", {
    folder: cloudFolder,
    resourceType,
    sizeBytes: buffer.length,
    eagerAsync: isVideo,
    hasWebhook: !!notificationUrl,
  });

  return new Promise<UploadBufferResult>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: cloudFolder,
        resource_type: resourceType,
        // Videos use authenticated delivery — unsigned/public URLs will not work.
        ...(isVideo
          ? {
              type: "authenticated" as const,
              eager: [...VIDEO_STREAMING_EAGER],
              eager_async: true,
              ...(notificationUrl
                ? { eager_notification_url: notificationUrl }
                : {}),
            }
          : {}),
      },
      (error, result) => {
        if (error || !result) {
          const message =
            typeof error === "object" && error && "message" in error
              ? String((error as { message: unknown }).message)
              : "Cloudinary upload failed";
          log.error("uploadBuffer failed", {
            folder: cloudFolder,
            resourceType,
            sizeBytes: buffer.length,
            durationMs: Date.now() - startedAt,
            errMessage: message,
          });
          reject(new Error(message));
          return;
        }
        log.debug("uploadBuffer complete", {
          folder: cloudFolder,
          resourceType,
          publicId: result.public_id,
          sizeBytes: buffer.length,
          durationMs: Date.now() - startedAt,
          streamingPending: isVideo,
        });
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          ...(isVideo
            ? {
                streamingPending: true,
                eager: result.eager ?? result.eager_status ?? null,
              }
            : {}),
        });
      }
    );
    stream.end(buffer);
  });
}

export type SignedVideoOptions = {
  /** Visible watermark text burned in at request time (viewer name / id). */
  watermarkText: string;
  /** Seconds until the signed URL expires. Default 3600 (60 min). */
  expiresInSec?: number;
};

/**
 * Build a short-lived signed URL for an authenticated Cloudinary video (progressive MP4),
 * with a per-viewer text overlay. Never call this from the client.
 */
export function generateSignedVideoUrl(
  publicId: string,
  options: SignedVideoOptions
): { url: string; expiresAt: number } {
  if (!configured) {
    throw new Error("Cloudinary is not configured");
  }

  const expiresInSec = options.expiresInSec ?? VIDEO_URL_TTL_SEC;
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;

  const safeText =
    options.watermarkText
      .slice(0, 80)
      .replace(/[,/]/g, " ")
      .trim() || "viewer";

  const url = cloudinary.url(publicId, {
    resource_type: "video",
    type: "authenticated",
    secure: true,
    ...deliveryAuthOptions(expiresAt),
    transformation: [
      {
        overlay: {
          font_family: "Arial",
          font_size: 18,
          font_weight: "bold",
          text: safeText,
        },
        color: "#FFFFFF",
        opacity: 45,
        gravity: "south_east",
        x: 16,
        y: 16,
      },
    ],
  });

  return { url, expiresAt };
}

export type SignedStreamingOptions = {
  expiresInSec?: number;
};

/**
 * Signed authenticated HLS (.m3u8) or DASH (.mpd) manifest URL.
 * Transformations must match the eager upload config (sp_auto only — no on-the-fly overlays).
 */
export function generateSignedStreamingUrl(
  publicId: string,
  format: StreamingFormat,
  options: SignedStreamingOptions = {}
): { url: string; expiresAt: number; format: StreamingFormat } {
  if (!configured) {
    throw new Error("Cloudinary is not configured");
  }

  const expiresInSec = options.expiresInSec ?? VIDEO_URL_TTL_SEC;
  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSec;

  const url = cloudinary.url(publicId, {
    resource_type: "video",
    type: "authenticated",
    secure: true,
    ...deliveryAuthOptions(expiresAt),
    streaming_profile: "auto",
    format,
  });

  return { url, expiresAt, format };
}

/**
 * Probe a signed manifest URL. Cloudinary returns 423 while DASH/HLS is still processing.
 */
export async function probeStreamingUrl(
  url: string
): Promise<"ready" | "processing" | "error"> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      redirect: "follow",
    });
    if (res.status === 423) return "processing";
    if (res.ok || res.status === 206) return "ready";
    // Some CDNs reject Range on manifests — retry without range
    if (res.status === 400 || res.status === 416) {
      const full = await fetch(url, { method: "HEAD", redirect: "follow" });
      if (full.status === 423) return "processing";
      if (full.ok) return "ready";
      return "error";
    }
    return "error";
  } catch {
    return "error";
  }
}

export { cloudinary, VIDEO_URL_TTL_SEC, authTokenKey };
