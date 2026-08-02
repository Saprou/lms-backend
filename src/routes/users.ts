import { Router } from "express";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, async (req, res) => {
  const users = await prisma.user.findMany({
    where: { id: { not: req.user!.id } },
    select: { id: true, name: true, email: true, role: true, image: true },
    orderBy: { name: "asc" },
    take: 100,
  });

  return res.json({ users });
});

export default router;
