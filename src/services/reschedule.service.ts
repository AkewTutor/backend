import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { recordStudentCausedMiss, recordTutorCausedMiss } from './sessionMiss.service.js';
import { dispatchNotification } from './notification.service.js';

/**
 * A recurring AvailabilitySlot repeats weekly: the weekday and time-of-day (UTC) of its
 * startTime/endTime define the window (same convention generateSessionsForCohort uses).
 * Slots without usable start/end times cannot be evaluated and are treated as open.
 */
function fitsAnySlot(
  slots: Array<{ startTime?: Date | string | null; endTime?: Date | string | null }>,
  requested: Date,
): boolean {
  if (Number.isNaN(requested.getTime())) return false;
  const minutesOfDay = (d: Date) => d.getUTCHours() * 60 + d.getUTCMinutes();
  const reqDay = requested.getUTCDay();
  const reqMin = minutesOfDay(requested);

  return slots.some((slot) => {
    if (!slot.startTime || !slot.endTime) return true;
    const start = new Date(slot.startTime);
    const end = new Date(slot.endTime);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return true;
    return (
      start.getUTCDay() === reqDay && reqMin >= minutesOfDay(start) && reqMin < minutesOfDay(end)
    );
  });
}

const OPEN_STATUSES = ['SCHEDULED', 'RESCHEDULED'] as const;

function newEndFor(session: { scheduledStart: Date; scheduledEnd: Date | null }, newStart: Date) {
  const hour = 60 * 60 * 1000;
  const length = session.scheduledEnd
    ? Math.max(session.scheduledEnd.getTime() - session.scheduledStart.getTime(), hour)
    : hour;
  return new Date(newStart.getTime() + length);
}

export async function assertNoConflict(
  session: { id: string; cohortId: string; scheduledStart: Date; scheduledEnd: Date | null },
  tutorId: string,
  newStart: Date,
) {
  if (newStart.getTime() <= Date.now()) {
    throw new ApiError(400, 'Requested time is in the past');
  }
  const newEnd = newEndFor(session, newStart);
  const members = await prisma.cohortMembership.findMany({
    where: { cohortId: session.cohortId, status: 'ACTIVE' },
    select: { studentId: true },
  });
  const studentIds = members.map((m) => m.studentId);

  const clash = await prisma.scheduledSession.findFirst({
    where: {
      id: { not: session.id },
      status: { in: [...OPEN_STATUSES] },
      scheduledStart: { lt: newEnd },
      scheduledEnd: { gt: newStart },
      OR: [
        { cohort: { tutorId } },
        ...(studentIds.length
          ? [
              {
                cohort: {
                  memberships: {
                    some: { studentId: { in: studentIds }, status: 'ACTIVE' as const },
                  },
                },
              },
            ]
          : []),
      ],
    },
    select: { cohort: { select: { tutorId: true } } },
  });
  if (clash) {
    throw new ApiError(
      409,
      clash.cohort.tutorId === tutorId
        ? 'The tutor already has a class at that time'
        : 'A student in this class already has another class at that time',
    );
  }
}

const FREE_RESCHEDULES_PER_MONTH = 2;

export async function countFreeReschedules(callerId: string) {
  const now = new Date();
  const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return prisma.rescheduleRequest.count({
    where: {
      requestedById: callerId,
      createdAt: { gte: startOfMonth },
      status: { in: ['APPLIED', 'APPROVED'] },
    },
  });
}

export async function enforceMonthlyCap(callerId: string) {
  const count = await countFreeReschedules(callerId);
  if (count >= FREE_RESCHEDULES_PER_MONTH) {
    throw new ApiError(
      409,
      'Free reschedule limit reached for this month — further changes require Admin review',
    );
  }
  return { freeReschedulesUsedThisMonth: count };
}

async function notifyAdmins(title: string, body: string) {
  try {
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
    await Promise.all(
      admins.map((a) =>
        dispatchNotification(a.id, 'ADMIN_REVIEW_REQUIRED', {
          title,
          body,
          link: '/admin/reschedules',
        }),
      ),
    );
  } catch {
    /* a notification failure must not block the request */
  }
}

async function notifyRequester(userId: string, role: string | undefined, approved: boolean) {
  try {
    await dispatchNotification(userId, 'CLASS_RESCHEDULED', {
      title: approved ? 'Reschedule approved' : 'Reschedule declined',
      body: approved
        ? 'An admin approved your reschedule request. The class time has changed.'
        : 'An admin declined your reschedule request. The class stays at its current time.',
      link: role === 'TUTOR' ? '/tutor/classes' : '/student/upcoming-classes',
    });
  } catch {
    /* ignore */
  }
}

export async function requestReschedule(
  callerId: string,
  sessionId: string,
  requestedNewStart: Date,
) {
  const session = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: { cohort: true },
  });
  if (!session) throw new ApiError(404, 'Session not found');

  const actualTutorId = (session as any).cohort?.tutorId || (session as any).tutorId;
  const now = new Date();
  const noticeMs = session.scheduledStart.getTime() - now.getTime();
  const noticeHours = noticeMs / (1000 * 60 * 60);

  if (noticeHours < 12) {
    if (callerId === actualTutorId) {
      await recordTutorCausedMiss(sessionId, 'LATE_CANCELLATION');
    } else {
      await recordStudentCausedMiss(sessionId, 'LATE_CANCELLATION');
    }
    return { classification: 'SAME_DAY_MISS' as const };
  }

  const slots = await prisma.availabilitySlot.findMany({
    where: { tutorId: actualTutorId, isRecurring: true },
  });
  if (slots.length === 0 || !fitsAnySlot(slots, requestedNewStart)) {
    throw new ApiError(400, "Requested time is outside the tutor's availability");
  }

  await assertNoConflict(session, session.cohort.tutorId, requestedNewStart);

  const waiting = await prisma.rescheduleRequest.findFirst({
    where: { sessionId, status: 'PENDING_REVIEW' },
  });
  if (waiting) {
    throw new ApiError(
      409,
      'A reschedule request for this class is already waiting for admin review',
    );
  }

  const used = await countFreeReschedules(callerId);
  if (used >= FREE_RESCHEDULES_PER_MONTH) {
    const pending = await prisma.rescheduleRequest.create({
      data: {
        sessionId,
        requestedById: callerId,
        requestedNewStart,
        noticeHours,
        classification: 'FREE_RESCHEDULE',
        status: 'PENDING_REVIEW',
      },
    });
    await notifyAdmins(
      'Reschedule needs review',
      'A user passed the 2 free reschedules this month and asked to move a class.',
    );
    return { ...pending, pendingApproval: true };
  }

  const request = await prisma.rescheduleRequest.create({
    data: {
      sessionId,
      requestedById: callerId,
      requestedNewStart,
      noticeHours,
      classification: 'FREE_RESCHEDULE',
    },
  });

  await prisma.scheduledSession.update({
    where: { id: sessionId },
    data: {
      scheduledStart: requestedNewStart,
      // Keep the class length: the end moves with the start.
      scheduledEnd: newEndFor(session, requestedNewStart),
    },
  });

  return request;
}

export async function listPendingReschedules() {
  const rows = await prisma.rescheduleRequest.findMany({
    where: { status: 'PENDING_REVIEW' },
    orderBy: { createdAt: 'asc' },
    include: {
      requestedBy: { select: { id: true, name: true, email: true, role: true } },
      session: { include: { cohort: { include: { subject: true } } } },
    },
  });
  return {
    requests: rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      requestedBy: r.requestedBy,
      requestedNewStart: r.requestedNewStart,
      sessionId: r.sessionId,
      currentStart: r.session.scheduledStart,
      currentEnd: r.session.scheduledEnd,
      cohortId: r.session.cohortId,
      format: r.session.cohort.format,
      subjectName: r.session.cohort.subject.name,
    })),
  };
}

export async function reviewReschedule(
  adminId: string,
  requestId: string,
  decision: 'APPROVE' | 'REJECT',
) {
  const request = await prisma.rescheduleRequest.findUnique({
    where: { id: requestId },
    include: {
      requestedBy: { select: { role: true } },
      session: { include: { cohort: true } },
    },
  });
  if (!request) throw new ApiError(404, 'Reschedule request not found');
  if (request.status !== 'PENDING_REVIEW')
    throw new ApiError(409, 'This request was already reviewed');

  const { session } = request;
  const reviewed = { reviewedById: adminId, reviewedAt: new Date() };
  const role = (request as any).requestedBy?.role;

  if (decision === 'REJECT') {
    const result = await prisma.rescheduleRequest.update({
      where: { id: requestId },
      data: { status: 'REJECTED', ...reviewed },
    });
    await notifyRequester(request.requestedById, role, false);
    return result;
  }

  if (!['SCHEDULED', 'RESCHEDULED'].includes(session.status)) {
    throw new ApiError(409, 'The class is no longer open for rescheduling');
  }
  if (request.requestedNewStart.getTime() <= Date.now()) {
    throw new ApiError(400, 'The requested time has passed');
  }
  await assertNoConflict(session, session.cohort.tutorId, request.requestedNewStart);

  const [, result] = await prisma.$transaction([
    prisma.scheduledSession.update({
      where: { id: session.id },
      data: {
        scheduledStart: request.requestedNewStart,
        scheduledEnd: newEndFor(session, request.requestedNewStart),
      },
    }),
    prisma.rescheduleRequest.update({
      where: { id: requestId },
      data: { status: 'APPROVED', ...reviewed },
    }),
  ]);
  await notifyRequester(request.requestedById, role, true);
  return result;
}
