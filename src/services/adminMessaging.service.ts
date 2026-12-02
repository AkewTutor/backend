import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';

export async function viewThreadForDispute(threadId: string, page: number, limit: number) {
  const thread = await prisma.messageThread.findUnique({ where: { id: threadId } });
  if (!thread) {
    throw new ApiError(404, 'Thread not found');
  }

  const skip = (page - 1) * limit;
  const [messages, total] = await Promise.all([
    prisma.message.findMany({
      where: { threadId },
      include: { sender: { select: { name: true, role: true } } },
      orderBy: { createdAt: 'asc' },
      skip,
      take: limit,
    }),
    prisma.message.count({ where: { threadId } }),
  ]);

  const withSender = (messages as any[]).map(({ sender, ...m }) => ({
    ...m,
    senderName: sender?.name ?? undefined,
    senderRole: sender?.role ?? undefined,
  }));
  return { ...thread, messages: withSender, page, limit, total };
}

export async function closeThread(threadId: string, adminId: string, reason: string) {
  const thread = await prisma.messageThread.findUnique({ where: { id: threadId } });
  if (!thread) {
    throw new ApiError(404, 'Thread not found');
  }

  return prisma.messageThread.update({
    where: { id: threadId },
    data: {
      status: 'CLOSED_BY_ADMIN',
      closedById: adminId,
      closedAt: new Date(),
    },
  });
}

export async function listThreadsForAdmin(page: number, limit: number) {
  const skip = (page - 1) * limit;
  const [rows, total] = await Promise.all([
    prisma.messageThread.findMany({
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: {
        _count: { select: { messages: true } },
        cohort: {
          select: {
            format: true,
            subject: { select: { name: true } },
            tutor: { select: { user: { select: { name: true } } } },
            memberships: {
              select: { status: true, student: { select: { user: { select: { name: true } } } } },
            },
          },
        },
      },
    }),
    prisma.messageThread.count(),
  ]);

  const threads = (rows as any[]).map((t) => ({
    id: t.id,
    cohortId: t.cohortId,
    status: t.status,
    createdAt: t.createdAt,
    messageCount: t._count?.messages ?? 0,
    format: t.cohort?.format,
    subjectName: t.cohort?.subject?.name ?? null,
    tutorName: t.cohort?.tutor?.user?.name ?? null,
    studentNames: (t.cohort?.memberships ?? [])
      .map((m: any) => m.student?.user?.name)
      .filter(Boolean),
  }));

  return { threads, page, limit, total };
}
