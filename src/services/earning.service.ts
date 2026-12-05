import { prisma } from '../config/db.js';
import { Prisma, EarningRateType } from '@prisma/client';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

export async function creditEarning(sessionId: string, tutorId: string, rateType: EarningRateType) {
  const existing = await prisma.tutorEarning.findUnique({ where: { sessionId } });
  if (existing) return existing;

  const session = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: { cohort: { select: { format: true } } },
  });
  if (!session) throw new ApiError(404, 'Session not found');

  const format = (session as any).cohort?.format;
  const config = await prisma.pricingConfig.findFirst({
    where: { isActive: true, ...(format ? { format } : {}) },
  });
  if (!config)
    throw new ApiError(500, `No active pricing config found for ${format ?? 'this format'}`);

  let amountRaw = new Prisma.Decimal(config.tutorSharePerHour);
  if (rateType === 'REDUCED_MAKEUP') {
    amountRaw = amountRaw.times(0.5);
  }

  const amount = amountRaw.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);

  return prisma.tutorEarning.create({
    data: {
      sessionId,
      tutorId,
      rateType,
      amount,
    },
  });
}

export async function getEarningsForTutor(tutorId: string, page: number, limit: number) {
  const skip = (page - 1) * limit;

  const [earnings, total] = await Promise.all([
    prisma.tutorEarning.findMany({
      where: { tutorId },
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        session: { select: { scheduledStart: true, cohort: { select: { format: true } } } },
      },
    }),
    prisma.tutorEarning.count({ where: { tutorId } }),
  ]);

  const unpaidEarnings = await prisma.tutorEarning.findMany({
    where: { tutorId, payoutId: null },
  });

  const upcomingAmount = unpaidEarnings
    .reduce((acc, curr) => {
      return acc.plus(curr.amount);
    }, new Prisma.Decimal(0))
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    .toFixed(2);

  const now = new Date();
  return {
    earnings,
    page,
    limit,
    total,
    upcomingPayout: {
      amount: upcomingAmount,
      estimatedTotal: upcomingAmount,
      periodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
      periodEnd: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
      ).toISOString(),
      expectedDate: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
      ).toISOString(),
    },
  };
}

/** Credits the cohort tutor for a COMPLETED session. Idempotent (one earning per session); never throws. */
export async function creditEarningForSession(sessionId: string) {
  try {
    const s = await prisma.scheduledSession.findUnique({
      where: { id: sessionId },
      select: { status: true, isMakeup: true, cohort: { select: { tutorId: true } } },
    });
    if (!s || s.status !== 'COMPLETED' || !s.cohort?.tutorId) return null;
    return await creditEarning(sessionId, s.cohort.tutorId, s.isMakeup ? 'REDUCED_MAKEUP' : 'FULL');
  } catch (error) {
    logger.error(error, 'Tutor earning credit failed');
    return null;
  }
}
