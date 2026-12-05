import { prisma } from '../config/db.js';

export async function pauseForNonPayment(membershipId: string) {
  return prisma.paymentPause.create({
    data: {
      cohortMembershipId: membershipId,
      reason: 'NONPAYMENT',
      startedAt: new Date(),
    },
  });
}

export async function resumeOnPayment(membershipId: string) {
  const activePause = await prisma.paymentPause.findFirst({
    where: { cohortMembershipId: membershipId, endedAt: null },
    orderBy: { startedAt: 'desc' },
  });

  if (!activePause) return;

  await prisma.paymentPause.update({
    where: { id: activePause.id },
    data: { endedAt: new Date() },
  });

  await rescheduleSessionsDuringPause(membershipId);
}

export async function rescheduleSessionsDuringPause(membershipId: string) {
  const pause = await prisma.paymentPause.findFirst({
    where: { cohortMembershipId: membershipId },
    orderBy: { endedAt: 'desc' },
  });

  if (!pause || !pause.endedAt) {
    return { rescheduled: [] };
  }

  const sessions = await prisma.scheduledSession.findMany({
    where: {
      cohort: {
        memberships: { some: { id: membershipId } },
      },
      status: { in: ['SCHEDULED', 'RESCHEDULED'] },
      scheduledStart: {
        gte: pause.startedAt,
        lte: pause.endedAt,
      },
    },
  });

  const rescheduled = [];
  for (const session of sessions) {
    await prisma.scheduledSession.update({
      where: { id: session.id },
      data: { status: 'PAYMENT_PAUSE_RESCHEDULED' },
    });
    rescheduled.push(session.id);
  }

  return { rescheduled };
}

/**
 * Starts a NONPAYMENT pause for every ACTIVE membership whose latest paid billing period
 * has ended and that has no open pause. Safe to run repeatedly.
 */
export async function pauseOverdueMemberships() {
  const now = new Date();
  const memberships = await prisma.cohortMembership.findMany({
    where: { status: 'ACTIVE', billingCycleAnchorDate: { not: null } },
    select: { id: true },
  });

  let paused = 0;
  for (const m of memberships) {
    const [last, open] = await Promise.all([
      prisma.payment.findFirst({
        where: { cohortMembershipId: m.id, status: 'SUCCESS' },
        orderBy: { billingPeriodEnd: 'desc' },
        select: { billingPeriodEnd: true },
      }),
      prisma.paymentPause.findFirst({
        where: { cohortMembershipId: m.id, endedAt: null },
        select: { id: true },
      }),
    ]);
    if (!last || open || last.billingPeriodEnd >= now) continue;
    await pauseForNonPayment(m.id);
    paused++;
  }
  return { paused };
}
