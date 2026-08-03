import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";
import { paginationMeta, parsePagination } from "../lib/pagination.js";

const router = Router();

router.get("/", requireAuth, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { limit: 20 });
  const where = { userId: req.user!.id };

  const [total, notifications, unreadCount] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.notification.count({
      where: { userId: req.user!.id, readAt: null },
    }),
  ]);

  return res.json({
    notifications,
    unreadCount,
    pagination: paginationMeta(total, page, limit),
  });
});

router.get("/unread-count", requireAuth, async (req, res) => {
  const unreadCount = await prisma.notification.count({
    where: { userId: req.user!.id, readAt: null },
  });
  return res.json({ unreadCount });
});

router.post("/:id/read", requireAuth, async (req, res) => {
  const { id } = req.params;
  const existing = await prisma.notification.findFirst({
    where: { id, userId: req.user!.id },
  });
  if (!existing) {
    return res.status(404).json({ error: "Not found" });
  }

  const notification = await prisma.notification.update({
    where: { id },
    data: { readAt: existing.readAt ?? new Date() },
  });

  return res.json({ notification });
});

router.post("/read-all", requireAuth, async (req, res) => {
  const result = await prisma.notification.updateMany({
    where: { userId: req.user!.id, readAt: null },
    data: { readAt: new Date() },
  });
  return res.json({ updated: result.count });
});

export default router;
