import { prisma } from '../config/db.js';
import { Prisma } from '@prisma/client';
import ApiError from '../utils/ApiError.js';

export async function generateMonthlyPayouts(
  periodStart: string,
  periodEnd: string,
  tutorId?: string,
) {
  const start = new Date(periodStart);
  const end = new Date(periodEnd);

  const earnings = await prisma.tutorEarning.findMany({
    where: {
      payoutId: null,
      ...(tutorId ? { tutorId } : {}),
      createdAt: { gte: start, lte: end },
    },
  });

  const byTutor: Record<string, typeof earnings> = {};
  for (const e of earnings) {
    if (!byTutor[e.tutorId]) byTutor[e.tutorId] = [];
    byTutor[e.tutorId].push(e);
  }

  let createdCount = 0;

  for (const tutorId of Object.keys(byTutor)) {
    const tutorEarnings = byTutor[tutorId];
    const total = tutorEarnings.reduce((acc, curr) => acc.plus(curr.amount), new Prisma.Decimal(0));

    await prisma.$transaction(async (tx) => {
      const payout = await tx.payout.create({
        data: {
          tutorId,
          periodStart: start,
          periodEnd: end,
          totalAmount: total.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2),
          status: 'PENDING',
        },
      });
      await tx.tutorEarning.updateMany({
        where: { id: { in: tutorEarnings.map((e) => e.id) } },
        data: { payoutId: payout.id },
      });
    });
    createdCount++;
  }

  return { created: createdCount };
}

export async function markPaid(payoutId: string, adminId: string) {
  const payout = await prisma.payout.findUnique({ where: { id: payoutId } });
  if (!payout) throw new ApiError(404, 'Payout not found');

  if (payout.status === 'PAID') {
    throw new ApiError(409, 'This payout has already been marked as paid');
  }

  return prisma.payout.update({
    where: { id: payoutId },
    data: {
      status: 'PAID',
      paidAt: new Date(),
    },
  });
}

export async function adminAdjust(
  payoutId: string,
  adminId: string,
  data: { totalAmount: string },
) {
  const payout = await prisma.payout.findUnique({ where: { id: payoutId } });
  if (!payout) throw new ApiError(404, 'Payout not found');

  if (payout.status === 'PAID') {
    throw new ApiError(409, 'Cannot adjust a payout that is already paid');
  }

  return prisma.payout.update({
    where: { id: payoutId },
    data: {
      totalAmount: data.totalAmount,
    },
  });
}

export async function listPayouts(filters: {
  tutorId?: string;
  status?: string;
  page?: number;
  limit?: number;
}) {
  const page = filters.page || 1;
  const limit = filters.limit || 20;
  const skip = (page - 1) * limit;

  const where: Prisma.PayoutWhereInput = {};
  if (filters.tutorId) where.tutorId = filters.tutorId;
  if (filters.status) where.status = filters.status as any;

  const [rows, total] = await Promise.all([
    prisma.payout.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        tutor: { select: { user: { select: { name: true } } } },
        _count: { select: { earnings: true } },
      },
    }),
    prisma.payout.count({ where }),
  ]);

  const payouts = rows.map((p: any) => ({
    ...p,
    tutorName: p.tutor?.user?.name ?? undefined,
    sessionCount: p._count?.earnings,
  }));

  return { payouts, page, limit, total };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CYCLE_DAYS = 30;
const APPEARS_WITHIN_DAYS = 3; // listed from day 27 of the cycle

/**
 * Tutors with unpaid earnings whose pay cycle (30 days from their last paid payout,
 * or from verification when never paid) is due within 3 days, due today, or overdue.
 */
export async function listDuePayouts(filter?: string) {
  const now = new Date();
  const unpaid = await prisma.tutorEarning.groupBy({
    by: ['tutorId'],
    where: { payoutId: null },
    _sum: { amount: true },
    _count: { _all: true },
  });

  const due = [];
  for (const g of unpaid) {
    const [tutor, lastPaid] = await Promise.all([
      prisma.tutorProfile.findUnique({
        where: { id: g.tutorId },
        select: { createdAt: true, verifiedAt: true, user: { select: { name: true } } },
      }),
      prisma.payout.findFirst({
        where: { tutorId: g.tutorId, status: 'PAID' },
        orderBy: { paidAt: 'desc' },
        select: { paidAt: true },
      }),
    ]);
    if (!tutor) continue;

    const cycleStart = lastPaid?.paidAt ?? tutor.verifiedAt ?? tutor.createdAt;
    const dueDate = new Date(cycleStart.getTime() + CYCLE_DAYS * DAY_MS);
    const daysLeft = Math.ceil((dueDate.getTime() - now.getTime()) / DAY_MS) || 0;
    if (daysLeft > APPEARS_WITHIN_DAYS) continue;

    if (filter === 'OVERDUE' && daysLeft >= 0) continue;
    if (filter === 'TODAY' && daysLeft !== 0) continue;
    if (['1', '2', '3'].includes(filter ?? '') && daysLeft !== Number(filter)) continue;

    due.push({
      tutorId: g.tutorId,
      tutorName: tutor.user?.name ?? null,
      cycleStart: cycleStart.toISOString(),
      dueDate: dueDate.toISOString(),
      daysLeft,
      status: daysLeft < 0 ? 'OVERDUE' : daysLeft === 0 ? 'TODAY' : 'UPCOMING',
      sessionCount: g._count._all,
      totalAmount: new Prisma.Decimal(g._sum.amount ?? 0)
        .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
        .toFixed(2),
    });
  }

  return due.sort((a, b) => a.daysLeft - b.daysLeft);
}
