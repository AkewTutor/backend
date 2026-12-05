import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { creditEarningForSession } from './earning.service.js';
import { assertAccountStatusAllowsAccess } from './studentProfile.service.js';
import { BILLING_CYCLE_WEEKS, readCohortSchedule } from './cohortSchedule.service.js';

export async function generateSessionsForCohort(cohortId: string): Promise<{ created: number }> {
  const cohort = await prisma.cohort.findUnique({ where: { id: cohortId } });
  if (!cohort) throw new Error('Cohort not found');

  const recurringSlots =
    readCohortSchedule(cohort.schedule) ??
    (await prisma.availabilitySlot.findMany({
      where: { tutorId: cohort.tutorId, isRecurring: true },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    }));

  let sessionsPerWeek = cohort.sessionsPerWeek;
  if (sessionsPerWeek === null) {
    sessionsPerWeek = recurringSlots.length;
    await prisma.cohort.update({
      where: { id: cohortId },
      data: { sessionsPerWeek },
    });
  }

  // Generate sessions for the 28-day cycle (sessionsPerWeek * 4)
  const existingSessions = await prisma.scheduledSession.findMany({
    where: { cohortId },
  });
  if (existingSessions.length >= sessionsPerWeek * BILLING_CYCLE_WEEKS) {
    return { created: 0 };
  }

  // Slots store a fixed anchor date; roll each one forward to its first occurrence
  // after now (UTC), then add plain 7-day UTC steps.
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const now = Date.now();
  const sessionsToCreate: Array<{
    cohortId: string;
    scheduledStart: Date;
    scheduledEnd: Date;
    status: 'SCHEDULED';
  }> = [];
  for (const slot of recurringSlots.slice(0, sessionsPerWeek)) {
    const anchorStart = new Date(slot.startTime).getTime();
    const anchorEnd = new Date(slot.endTime).getTime();
    if (Number.isNaN(anchorStart) || Number.isNaN(anchorEnd)) continue;
    const weeksToSkip = anchorStart > now ? 0 : Math.ceil((now - anchorStart) / WEEK_MS);
    for (let week = 0; week < BILLING_CYCLE_WEEKS; week++) {
      const offset = (weeksToSkip + week) * WEEK_MS;
      sessionsToCreate.push({
        cohortId,
        scheduledStart: new Date(anchorStart + offset),
        scheduledEnd: new Date(anchorEnd + offset),
        status: 'SCHEDULED' as const,
      });
    }
  }

  const result = await prisma.scheduledSession.createMany({
    data: sessionsToCreate,
  });

  return { created: result.count };
}

/** Minutes before the start from which the tutor may add or change the Jitsi link. */
export const LINK_WINDOW_MINUTES = 30;

export async function provideJitsiLink(tutorId: string, sessionId: string, jitsiLinkUrl: string) {
  const session = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: { cohort: true },
  });
  if (!session) throw new ApiError(404, 'Session not found');

  // ScheduledSession has no tutorId column — the owning tutor is the cohort's tutor.
  const ownerTutorId = (session as any).tutorId ?? (session as any).cohort?.tutorId;
  if (ownerTutorId && ownerTutorId !== tutorId) {
    throw new ApiError(403, 'Not authorized to provide a link for this session');
  }

  if (!['SCHEDULED', 'RESCHEDULED'].includes(session.status)) {
    throw new ApiError(400, 'A link can only be added to an upcoming class');
  }

  const now = new Date();
  const diffMinutes = (session.scheduledStart.getTime() - now.getTime()) / (1000 * 60);
  const started = diffMinutes <= 0;

  // The link can only be added or changed from LINK_WINDOW_MINUTES before the start.
  if (diffMinutes > LINK_WINDOW_MINUTES) {
    throw new ApiError(
      400,
      `You can add the link from ${LINK_WINDOW_MINUTES} minutes before the class starts`,
    );
  }
  if (started) {
    // Once the class has started an existing link is final; a missing link may still be added.
    if (session.jitsiLinkUrl) {
      throw new ApiError(
        409,
        'The class has already started, so the link can no longer be changed',
      );
    }
    if (session.scheduledEnd && now >= session.scheduledEnd) {
      throw new ApiError(400, 'This class has already ended');
    }
  }
  const providedLateNotice = started;

  const updated = await prisma.scheduledSession.update({
    where: { id: sessionId },
    data: {
      jitsiLinkUrl,
      jitsiLinkSentAt: now,
      // providedLateNotice is not a column — it is derived and returned below only.
    },
  });

  // The test expects providedLateNotice in the return object even if not in DB.
  return { ...updated, providedLateNotice };
}

export async function assertSessionAccessAllowed(
  callerId: string,
  callerRole: string,
  sessionId: string,
) {
  const session = await prisma.scheduledSession.findUnique({ where: { id: sessionId } });
  if (!session) throw new ApiError(404, 'Session not found');

  if (callerRole === 'STUDENT' || callerRole === 'PARENT') {
    const studentId = callerRole === 'STUDENT' ? callerId : callerId;
    await assertAccountStatusAllowsAccess(callerId);
  }

  if (callerRole === 'ADMIN') return session;
  if (callerRole === 'TUTOR') {
    const cohort = await prisma.cohort.findUnique({ where: { id: session.cohortId } });
    if (cohort?.tutorId === callerId) return session;
  } else {
    // Student or Parent: must have a CohortMembership
    const membership = await prisma.cohortMembership.findFirst({
      where: { cohortId: session.cohortId, studentId: callerId },
    });
    if (membership) return session;
  }

  throw new ApiError(403, 'Not authorized to view this session');
}

export async function markCompleted(tutorId: string, sessionId: string) {
  const session = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: { cohort: true },
  });
  if (!session) throw new ApiError(404, 'Session not found');

  const ownerTutorId = (session as any).tutorId ?? (session as any).cohort?.tutorId;
  if (ownerTutorId && ownerTutorId !== tutorId) {
    throw new ApiError(403, 'Not authorized to complete this session');
  }

  if (['COMPLETED', 'MISSED', 'CANCELLED'].includes(session.status)) {
    throw new ApiError(409, "This session's status cannot be changed");
  }

  // A class can only be completed after it has ended, and only if a link was delivered.
  if (session.scheduledEnd && new Date() < session.scheduledEnd) {
    throw new ApiError(400, 'The class has not ended yet');
  }
  if (!session.jitsiLinkUrl) {
    throw new ApiError(400, "A class without a link can't be marked completed");
  }

  const updated = await prisma.scheduledSession.update({
    where: { id: sessionId },
    data: { status: 'COMPLETED' },
  });
  await creditEarningForSession(sessionId);
  return updated;
}

const UPCOMING_STATUSES = ['SCHEDULED', 'RESCHEDULED', 'PAYMENT_PAUSE_RESCHEDULED'];
const ALL_STATUSES = [...UPCOMING_STATUSES, 'COMPLETED', 'MISSED', 'CANCELLED'];

// A membership counts as "in the class" once the first payment set its billing anchor
// and it has not ended. Unpaid or ended members must not see sessions or the Jitsi link.
const PAID_MEMBERSHIP = {
  billingCycleAnchorDate: { not: null },
  status: { not: 'ENDED' },
} as const;

function toPositiveInt(value: unknown, fallback: number, max: number): number {
  const n = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

/**
 * GET /sessions. Sessions belong to a cohort, so every paid member of a 1-to-3 / 1-to-5
 * cohort sees the same rows. Without options it lists every session of the caller's classes.
 * `upcoming=true` keeps sessions that have not ended and are still on the calendar,
 * soonest first. `status` filters by one status. Paging is applied after the query
 * (a cohort has only a handful of sessions per cycle).
 *  - Student: sessions of their paid, not-ended memberships.
 *  - Parent: `studentId` is required and the guardian link must be ACTIVE.
 *  - Tutor: sessions of their own cohorts.
 *  - Admin: all sessions.
 */
export async function listMySessions(callerId: string, callerRole: string, options: any = {}) {
  const where: any = {};

  if (callerRole === 'STUDENT' || callerRole === 'PARENT') {
    let studentId = callerId;
    if (callerRole === 'PARENT') {
      if (!options.studentId) throw new ApiError(400, 'studentId is required for parents');
      const parent = await prisma.parentProfile.findUnique({ where: { userId: callerId } });
      const relationship = parent
        ? await prisma.parentStudentRelationship.findFirst({
            where: { parentId: parent.id, studentId: options.studentId, status: 'ACTIVE' },
          })
        : null;
      if (!relationship) throw new ApiError(403, "Not authorized to view this student's sessions");
      studentId = options.studentId;
    }
    await assertAccountStatusAllowsAccess(studentId);
    const memberships = await prisma.cohortMembership.findMany({
      where: { studentId, ...PAID_MEMBERSHIP },
    });
    where.cohortId = { in: memberships.map((m) => m.cohortId) };
  } else if (callerRole === 'TUTOR') {
    where.cohort = { tutorId: callerId };
  }
  // ADMIN: no scope, all sessions.

  if (String(options.upcoming) === 'true') {
    where.scheduledEnd = { gte: new Date() };
    where.status = { in: UPCOMING_STATUSES };
  } else if (options.status) {
    if (!ALL_STATUSES.includes(String(options.status))) {
      throw new ApiError(400, 'Invalid session status');
    }
    where.status = options.status;
  }

  const rows = await prisma.scheduledSession.findMany({
    where,
    orderBy: { scheduledStart: 'asc' },
    include: {
      rescheduleRequests: {
        where: { status: 'PENDING_REVIEW' },
        select: { id: true, requestedNewStart: true },
        take: 1,
      },
      cohort: {
        select: {
          format: true,
          subject: { select: { name: true } },
          tutor: { select: { user: { select: { name: true } } } },
          memberships: { where: PAID_MEMBERSHIP, select: { id: true } },
        },
      },
    },
  });

  const all = rows.map(({ cohort, rescheduleRequests, ...session }: any) => ({
    ...session,
    pendingReschedule: rescheduleRequests?.[0] ?? null,
    subjectName: cohort?.subject?.name ?? null,
    tutorName: cohort?.tutor?.user?.name ?? null,
    format: cohort?.format ?? null,
    // A head count only: other students' identities are never exposed (FR-SP-030).
    memberCount: cohort?.memberships?.length ?? null,
  }));

  const page = toPositiveInt(options.page, 1, 1_000_000);
  const limit = toPositiveInt(options.limit, 20, 100);
  return {
    sessions: all.slice((page - 1) * limit, page * limit),
    page,
    limit,
    total: all.length,
  };
}

export async function getSession(callerId: string, callerRole: string, sessionId: string) {
  return assertSessionAccessAllowed(callerId, callerRole, sessionId);
}

// Stubs for future implementation
export async function generateMakeupSession(sessionId: string): Promise<any> {
  const original = await prisma.scheduledSession.findUnique({ where: { id: sessionId } });
  if (!original) throw new ApiError(404, 'Session not found');

  // Makeup for a tutor-caused miss: same slot, one week later (7-day makeup window).
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  return prisma.scheduledSession.create({
    data: {
      cohortId: original.cohortId,
      scheduledStart: new Date(original.scheduledStart.getTime() + WEEK_MS),
      scheduledEnd: new Date(original.scheduledEnd.getTime() + WEEK_MS),
      status: 'SCHEDULED',
      isMakeup: true,
      makeupForSessionId: sessionId,
    },
  });
}

export async function cancelSession(...args: any[]): Promise<any> {
  throw new Error('Not implemented');
}

export async function rescheduleSession(...args: any[]): Promise<any> {
  throw new Error('Not implemented');
}
