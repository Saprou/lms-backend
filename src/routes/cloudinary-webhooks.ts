import { Router } from "express";
import { prisma } from "../lib/db.js";
import { createLogger } from "../lib/logger.js";

const router = Router();
const log = createLogger("cloudinary-webhook");

/**
 * Cloudinary eager_async completion webhook.
 * Configure PUBLIC_API_URL + CLOUDINARY_WEBHOOK_TOKEN and pass as eager_notification_url.
 *
 * Body is typically application/x-www-form-urlencoded with notification_type=eager.
 */
router.post("/eager", async (req, res) => {
  const expected = process.env.CLOUDINARY_WEBHOOK_TOKEN;
  const provided =
    typeof req.query.token === "string" ? req.query.token : undefined;

  if (!expected || provided !== expected) {
    log.warn("eager webhook unauthorized");
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const body = req.body as Record<string, unknown>;
    const notificationType = String(
      body.notification_type ?? body.notificationType ?? ""
    );
    const publicId = String(body.public_id ?? body.publicId ?? "").trim();

    if (!publicId) {
      log.warn("eager webhook missing public_id", { notificationType });
      return res.status(400).json({ error: "Missing public_id" });
    }

    // Prefer treating unknown types as eager updates if public_id + eager payload present
    const isEager =
      notificationType === "eager" ||
      notificationType === "" ||
      body.eager != null;

    if (!isEager) {
      log.debug("eager webhook ignored", { publicId, notificationType });
      return res.json({ ok: true, ignored: true });
    }

    const failed =
      String(body.state ?? "").toLowerCase() === "failed" ||
      (Array.isArray(body.eager) &&
        body.eager.some(
          (e) =>
            e &&
            typeof e === "object" &&
            "status" in e &&
            String((e as { status: unknown }).status).toLowerCase() === "failed"
        ));

    const resultJson = JSON.stringify({
      notification_type: notificationType || "eager",
      eager: body.eager ?? null,
      batch_id: body.batch_id ?? null,
      state: body.state ?? null,
      receivedAt: new Date().toISOString(),
    });

    const updated = await prisma.lessonBlock.updateMany({
      where: {
        mediaPublicId: publicId,
        type: "VIDEO",
      },
      data: failed
        ? {
            streamingStatus: "FAILED",
            streamingResult: resultJson,
          }
        : {
            streamingStatus: "READY",
            streamingResult: resultJson,
            streamingReadyAt: new Date(),
          },
    });

    const status = failed ? "FAILED" : "READY";
    log.info("eager webhook processed", {
      publicId,
      notificationType: notificationType || "eager",
      status,
      blocksUpdated: updated.count,
      batchId: body.batch_id ?? null,
    });

    return res.json({
      ok: true,
      updated: updated.count,
      status,
    });
  } catch (error) {
    log.error("eager webhook failed", error);
    return res.status(500).json({ error: "Webhook processing failed" });
  }
});

export default router;
