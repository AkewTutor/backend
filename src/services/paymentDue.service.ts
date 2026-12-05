import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Warnings and renewal payments open this many days before the paid period ends. */
export const WARN_DAYS = 3;

export type PaymentDueStatus = 'OK' | 'DUE_SOON' | 'DUE_TODAY' | 'OVERDUE' | 'PAUSED';

export function daysUntil(date: Date, now = Date.now()): number {
  return Math.ceil((date.getTime() - now) / DAY_MS) || 0;
}

export function dueStatus(daysLeft: number, paused: boolean): PaymentDueStatus {
  if (paused) return 'PAUSED';
  if (daysLeft < 0) return 'OVERDUE';
  if (daysLeft === 0) return 'DUE_TODAY';
  if (daysLeft <= WARN_DAYS) return 'DUE_SOON';
  return 'OK';
}

async function billingState(membershipId: string) {
  const [pause, last] = await Promise.all([
    prisma.paymentPause.findFirst({
      where: { cohortMembershipId: membershipId, endedAt: null },
      select: { id: true },
    }),
    prisma.payment.findFirst({
      where: { cohortMembershipId: membershipId, status: 'SUCCESS' },
      orderBy: { billingPeriodEnd: 'desc' },
      select: { billingPeriodEnd: true },
    }),
  ]);
  return { paused: Boolean(pause), periodEnd: last?.billingPeriodEnd ?? null };
}

/** True when an ACTIVE membership may pay again: paused, or its paid period ends within 3 days or has ended. */
export async function isRenewalDue(membershipId: string): Promise<boolean> {
  const { paused, periodEnd } = await billingState(membershipId);
  if (paused) return true;
  if (!periodEnd) return false;
  return dueStatus(daysUntil(periodEnd), false) !== 'OK';
}

/** Next payment date and warning status for each ACTIVE membership of the student. */
export async function getNextPaymentDue(callerId: string, callerRole: string, studentId?: string) {
  let target = studentId;
  if (callerRole === 'STUDENT') {
    const sp = await prisma.studentProfile.findUnique({ where: { userId: callerId } });
    if (!sp) throw new ApiError(403, 'Student profile not found');
    target = sp.id;
  }
  if (!target) throw new ApiError(400, 'studentId is required for parents');

  if (callerRole === 'PARENT') {
    const parent = await prisma.parentProfile.findUnique({ where: { userId: callerId } });
    if (!parent) throw new ApiError(403, 'Parent profile not found');
    const rel = await prisma.parentStudentRelationship.findFirst({
      where: { parentId: parent.id, studentId: target, status: 'ACTIVE' },
    });
    if (!rel) throw new ApiError(403, 'Insufficient permissions');
  }

  const memberships = await prisma.cohortMembership.findMany({
    where: { studentId: target, status: 'ACTIVE', billingCycleAnchorDate: { not: null } },
    select: { id: true, cohort: { select: { format: true } } },
  });

  const items = [];
  for (const m of memberships) {
    const { paused, periodEnd } = await billingState(m.id);
    if (!paused && !periodEnd) continue;
    const next = periodEnd ?? new Date();
    const daysLeft = daysUntil(next);
    items.push({
      cohortMembershipId: m.id,
      format: m.cohort.format,
      nextPaymentDate: next.toISOString(),
      daysLeft,
      status: dueStatus(daysLeft, paused),
    });
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft);
}
/** Start of the next billing period: the end of the current paid period when paying early, otherwise now. */
export async function renewalPeriodStart(membershipId: string, now = new Date()): Promise<Date> {
  const { periodEnd } = await billingState(membershipId);
  return periodEnd && periodEnd.getTime() > now.getTime() ? periodEnd : now;
}

/** Start of the next billing period: the end of the current paid period when paying early, otherwise now. */
export async function renewalPeriodStart(membershipId: string, now = new Date()): Promise<Date> {
  const { periodEnd } = await billingState(membershipId);
  return periodEnd && periodEnd.getTime() > now.getTime() ? periodEnd : now;
}
