import { NotificationType, Role } from "@prisma/client";
import { prisma } from "./db.js";

type NotifyInput = {
  userIds: string[];
  type: NotificationType;
  title: string;
  body?: string | null;
  href?: string | null;
  /** Never notify this user (usually the actor). */
  excludeUserId?: string;
};

export async function createNotifications(input: NotifyInput) {
  const uniqueIds = [
    ...new Set(
      input.userIds.filter((id) => id && id !== input.excludeUserId)
    ),
  ];
  if (uniqueIds.length === 0) return 0;

  const result = await prisma.notification.createMany({
    data: uniqueIds.map((userId) => ({
      userId,
      type: input.type,
      title: input.title,
      body: input.body ?? null,
      href: input.href ?? null,
    })),
  });

  return result.count;
}

/** Approved, non-blocked students in a level. */
export async function getActiveStudentIdsByLevel(levelId: string) {
  const students = await prisma.user.findMany({
    where: {
      role: Role.STUDENT,
      approved: true,
      blocked: false,
      levelId,
    },
    select: { id: true },
  });
  return students.map((s) => s.id);
}

/** All approved, non-blocked users except optionally one. */
export async function getActiveUserIds(excludeUserId?: string) {
  const users = await prisma.user.findMany({
    where: {
      blocked: false,
      ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      OR: [
        { role: Role.INSTRUCTOR },
        { role: Role.STUDENT, approved: true },
      ],
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

export async function getCourseAudienceIds(courseId: string, excludeUserId?: string) {
  const [enrollments, course] = await Promise.all([
    prisma.enrollment.findMany({
      where: {
        courseId,
        user: { role: Role.STUDENT, approved: true, blocked: false },
      },
      select: { userId: true },
    }),
    prisma.course.findUnique({
      where: { id: courseId },
      select: { instructorId: true },
    }),
  ]);

  const ids = enrollments.map((e) => e.userId);
  if (course?.instructorId) ids.push(course.instructorId);
  return [...new Set(ids.filter((id) => id !== excludeUserId))];
}
