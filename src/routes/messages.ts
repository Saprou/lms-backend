import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

const postSchema = z.object({
  recipientId: z.string(),
  body: z.string().min(1),
});

async function findOneToOneConversation(userId: string, recipientId: string) {
  const memberships = await prisma.conversationMember.findMany({
    where: { userId: { in: [userId, recipientId] } },
    include: {
      conversation: { include: { members: true } },
    },
  });

  for (const m of memberships) {
    const members = m.conversation.members;
    if (
      members.length === 2 &&
      members.some((mb) => mb.userId === userId) &&
      members.some((mb) => mb.userId === recipientId)
    ) {
      return m.conversation;
    }
  }
  return null;
}

router.get("/", requireAuth, async (req, res) => {
  const memberships = await prisma.conversationMember.findMany({
    where: { userId: req.user!.id },
    include: {
      conversation: {
        include: {
          members: {
            include: {
              user: { select: { id: true, name: true, image: true, role: true } },
            },
          },
          messages: {
            orderBy: { createdAt: "desc" },
            take: 1,
            include: {
              sender: { select: { id: true, name: true, image: true } },
            },
          },
        },
      },
    },
    orderBy: { conversation: { updatedAt: "desc" } },
  });

  const conversations = memberships.map((m) => ({
    id: m.conversation.id,
    updatedAt: m.conversation.updatedAt,
    members: m.conversation.members.map((mb) => mb.user),
    lastMessage: m.conversation.messages[0] ?? null,
  }));

  return res.json({ conversations });
});

router.post("/", requireAuth, async (req, res) => {
  try {
    const { recipientId, body } = postSchema.parse(req.body);

    if (recipientId === req.user!.id) {
      return res.status(400).json({ error: "Cannot message yourself" });
    }

    const recipient = await prisma.user.findUnique({ where: { id: recipientId } });
    if (!recipient) {
      return res.status(404).json({ error: "Recipient not found" });
    }

    let conversationId: string;
    const existing = await findOneToOneConversation(req.user!.id, recipientId);

    if (existing) {
      conversationId = existing.id;
    } else {
      const created = await prisma.conversation.create({
        data: {
          members: {
            create: [{ userId: req.user!.id }, { userId: recipientId }],
          },
        },
      });
      conversationId = created.id;
    }

    const message = await prisma.message.create({
      data: {
        conversationId,
        senderId: req.user!.id,
        body,
      },
      include: {
        sender: { select: { id: true, name: true, image: true } },
      },
    });

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        members: {
          include: {
            user: { select: { id: true, name: true, image: true, role: true } },
          },
        },
      },
    });

    return res.status(201).json({ conversation, message });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to send message" });
  }
});

async function requireMember(conversationId: string, userId: string) {
  return prisma.conversationMember.findUnique({
    where: {
      conversationId_userId: { conversationId, userId },
    },
  });
}

router.get("/:conversationId", requireAuth, async (req, res) => {
  const { conversationId } = req.params;

  const member = await requireMember(conversationId, req.user!.id);
  if (!member) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const messages = await prisma.message.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    include: {
      sender: { select: { id: true, name: true, image: true } },
    },
  });

  return res.json({ messages });
});

const replySchema = z.object({
  body: z.string().min(1),
});

router.post("/:conversationId", requireAuth, async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { body } = replySchema.parse(req.body);

    const member = await requireMember(conversationId, req.user!.id);
    if (!member) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const message = await prisma.message.create({
      data: {
        conversationId,
        senderId: req.user!.id,
        body,
      },
      include: {
        sender: { select: { id: true, name: true, image: true } },
      },
    });

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: new Date() },
    });

    return res.status(201).json({ message });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: error.issues });
    }
    return res.status(500).json({ error: "Failed to send message" });
  }
});

export default router;
