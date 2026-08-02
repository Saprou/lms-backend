import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

router.get("/", requireAuth, async (_req, res) => {
  const posts = await prisma.communityPost.findMany({
    include: {
      author: { select: { id: true, name: true, image: true, role: true } },
      _count: { select: { replies: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return res.json({ posts });
});

const createSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const data = createSchema.parse(req.body);

    const post = await prisma.communityPost.create({
      data: {
        title: data.title,
        body: data.body,
        authorId: req.user!.id,
      },
      include: {
        author: { select: { id: true, name: true, image: true, role: true } },
        _count: { select: { replies: true } },
      },
    });

    return res.status(201).json({ post });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create post" });
  }
});

router.get("/:postId", requireAuth, async (req, res) => {
  const { postId } = req.params;

  const post = await prisma.communityPost.findUnique({
    where: { id: postId },
    include: {
      author: { select: { id: true, name: true, image: true, role: true } },
      replies: {
        orderBy: { createdAt: "asc" },
        include: {
          author: { select: { id: true, name: true, image: true, role: true } },
        },
      },
    },
  });

  if (!post) {
    return res.status(404).json({ error: "Not found" });
  }

  return res.json({ post });
});

const replySchema = z.object({
  body: z.string().min(1),
});

router.post("/:postId", requireAuth, async (req, res) => {
  try {
    const { postId } = req.params;
    const { body } = replySchema.parse(req.body);

    const post = await prisma.communityPost.findUnique({ where: { id: postId } });
    if (!post) {
      return res.status(404).json({ error: "Not found" });
    }

    const reply = await prisma.communityReply.create({
      data: {
        postId,
        body,
        authorId: req.user!.id,
      },
      include: {
        author: { select: { id: true, name: true, image: true, role: true } },
      },
    });

    return res.status(201).json({ reply });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to create reply" });
  }
});

export default router;
