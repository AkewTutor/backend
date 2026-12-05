import { awardClassAttendanceXP } from './autoXp.service.js';
import { creditEarningForSession } from './earning.service.js';
import type { NotificationType, SessionStatus } from '@prisma/client';
import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { recordStudentCausedMiss, recordTutorCausedMiss } from './sessionMiss.service.js';
import { dispatchNotification } from './notification.service.js';
import { evaluateBadgesForCohort } from './badgeEngine.js';
import {
  resolveAttendance,
  type Outcome,
  type StudentAnswer,
  type TutorAnswer,
} from './attendance.resolve.js';

// #47 attendance, step 3: answers, automatic resolution, dispute and Admin review.
const HOUR = 60 * 60 * 1000;
export const ANSWER_WINDOW_HOURS = 24;
export const DISPUTE_WINDOW_HOURS = 48;
export const OVERRIDE_WINDOW_DAYS = 7;
const PAID_MEMBERSHIP = {
  billingCycleAnchorDate: { not: null },
  status: { not: 'ENDED' },
} as const;
const EVALUATED_STATUSES: SessionStatus[] = ['SCHEDULED', 'RESCHEDULED', 'COMPLETED'];

type Caller = { id: string; role: string };
type Link = { studentId: string; userId: string };

async function loadSession(sessionId: string) {
  const s = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: {
      recording: { select: { id: true, deletedAt: true } },
      cohort: {
        select: {
          tutorId: true,
          tutor: { select: { userId: true, user: { select: { name: true } } } },
          subject: { select: { name: true } },
          memberships: {
            where: PAID_MEMBERSHIP,
            select: {
              studentId: true,
              student: { select: { userId: true, user: { select: { name: true } } } },
            },
          },
        },
      },
    },
  });
  if (!s) throw new ApiError(404, 'Session not found');
  return s;
}
type LoadedSession = Awaited<ReturnType<typeof loadSession>>;

async function parentLinks(studentIds: string[]): Promise<Link[]> {
  if (!studentIds.length) return [];
  const rels = await prisma.parentStudentRelationship.findMany({
    where: { studentId: { in: studentIds }, status: 'ACTIVE' },
    select: { studentId: true, parent: { select: { userId: true } } },
  });
  return rels.map((r: any) => ({
    studentId: r.studentId as string,
    userId: r.parent.userId as string,
  }));
}

async function notify(
  userIds: string[],
  type: NotificationType,
  title: string,
  body: string,
  link: string,
) {
  await Promise.all(
    [...new Set(userIds)].map((id) =>
      dispatchNotification(id, type, { title, body, link }).catch(() => undefined),
    ),
  );
}

async function notifyAdmins(title: string, body: string) {
  try {
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
    await notify(
      admins.map((a: { id: string }) => a.id),
      'ADMIN_REVIEW_REQUIRED',
      title,
      body,
      '/admin/session-misses',
    );
  } catch {
    /* a notification failure must not block attendance */
  }
}

async function audit(
  sessionId: string,
  actorId: string | null,
  action: string,
  from: string | null,
  to: string | null,
  note?: string,
) {
  await prisma.attendanceAuditLog.create({
    data: { sessionId, actorId, action, fromState: from, toState: to, note: note ?? null },
  });
}

async function assertStudentCaller(
  caller: Caller,
  studentIdFromBody: string | undefined,
  cohortId: string,
) {
  let studentId: string;
  if (caller.role === 'STUDENT') {
    const sp = await prisma.studentProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!sp) throw new ApiError(403, 'Not authorized for this class');
    studentId = sp.id;
  } else if (caller.role === 'PARENT') {
    if (!studentIdFromBody) throw new ApiError(400, 'studentId is required for parents');
    const parent = await prisma.parentProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    const rel = parent
      ? await prisma.parentStudentRelationship.findFirst({
          where: { parentId: parent.id, studentId: studentIdFromBody, status: 'ACTIVE' },
          select: { id: true },
        })
      : null;
    if (!rel) throw new ApiError(403, 'Not authorized for this student');
    studentId = studentIdFromBody;
  } else {
    throw new ApiError(403, 'Not authorized for this class');
  }
  const m = await prisma.cohortMembership.findFirst({
    where: { cohortId, studentId, ...PAID_MEMBERSHIP },
    select: { id: true },
  });
  if (!m) throw new ApiError(403, 'Not authorized for this class');
  return studentId;
}

function assertOpenForAnswers(s: LoadedSession, now: Date) {
  if (now < s.scheduledEnd) throw new ApiError(400, 'The class has not ended yet');
  if (s.status === 'CANCELLED') throw new ApiError(409, 'This class was cancelled');
  if (s.attendanceState !== 'OPEN')
    throw new ApiError(409, 'Attendance for this class is already decided');
}

// ── Answers ─────────────────────────────────────────────────────────────

export async function submitTutorReport(
  caller: Caller,
  sessionId: string,
  body: {
    answer: TutorAnswer;
    durationMinutes?: number;
    reason?: string;
    roll?: Array<{ studentId: string; present: boolean }>;
  },
) {
  const s = await loadSession(sessionId);
  const tutor = await prisma.tutorProfile.findUnique({
    where: { userId: caller.id },
    select: { id: true },
  });
  if (!tutor || tutor.id !== s.cohort.tutorId)
    throw new ApiError(403, 'Not authorized for this class');
  assertOpenForAnswers(s, new Date());

  const members = new Set(s.cohort.memberships.map((m: any) => m.studentId as string));
  const roll = body.answer === 'HELD' ? (body.roll ?? []) : [];
  for (const r of roll)
    if (!members.has(r.studentId))
      throw new ApiError(400, 'Roll includes someone who is not in this class');

  await prisma.$transaction([
    prisma.attendanceReport.deleteMany({ where: { sessionId, reporterId: caller.id } }),
    prisma.attendanceReport.createMany({
      data: [
        {
          sessionId,
          reporterId: caller.id,
          studentId: null,
          answer: body.answer,
          durationMinutes: body.answer === 'HELD' ? (body.durationMinutes ?? null) : null,
          reason: body.reason ?? null,
        },
        ...roll.map((r) => ({
          sessionId,
          reporterId: caller.id,
          studentId: r.studentId,
          answer: (r.present ? 'PRESENT' : 'ABSENT') as 'PRESENT' | 'ABSENT',
        })),
      ],
    }),
    prisma.scheduledSession.update({
      where: { id: sessionId },
      data: {
        actualDurationMinutes: body.answer === 'HELD' ? (body.durationMinutes ?? null) : null,
      },
    }),
  ]);
  return resolveSession(sessionId);
}

export async function submitStudentReport(
  caller: Caller,
  sessionId: string,
  body: { answer: StudentAnswer; studentId?: string },
) {
  const s = await loadSession(sessionId);
  const studentId = await assertStudentCaller(caller, body.studentId, s.cohortId);
  assertOpenForAnswers(s, new Date());

  await prisma.$transaction([
    prisma.attendanceReport.deleteMany({ where: { sessionId, reporterId: caller.id, studentId } }),
    prisma.attendanceReport.create({
      data: { sessionId, reporterId: caller.id, studentId, answer: body.answer },
    }),
  ]);
  return resolveSession(sessionId);
}

// ── Resolution ──────────────────────────────────────────────────────────

/** Gathers the evidence, runs the rules and applies the result. Safe to call repeatedly (job, API). */
export async function resolveSession(sessionId: string, opts: { now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const s = await loadSession(sessionId);
  if (now < s.scheduledEnd || s.attendanceState !== 'OPEN') {
    return { state: s.attendanceState, changed: false, resolution: s.attendanceResolution };
  }
  if (!EVALUATED_STATUSES.includes(s.status)) {
    if (s.status === 'MISSED') {
      // Recorded by an Admin by hand before the system looked at it.
      const claimed = await claim(s, {
        attendanceState: 'RESOLVED',
        attendanceResolvedAt: now,
        attendanceResolvedBy: 'AUTO',
        attendanceResolution: 'MANUAL_MISS',
      });
      if (claimed) await audit(sessionId, null, 'RESOLVED', 'OPEN', 'RESOLVED', 'MANUAL_MISS');
    }
    return { state: s.attendanceState, changed: false, resolution: s.attendanceResolution };
  }

  const tutorUserId = s.cohort.tutor.userId as string;
  const members = s.cohort.memberships as any[];
  const [reports, joins, parents] = await Promise.all([
    prisma.attendanceReport.findMany({ where: { sessionId }, orderBy: { updatedAt: 'asc' } }),
    prisma.sessionJoin.findMany({ where: { sessionId }, select: { userId: true } }),
    parentLinks(members.map((m) => m.studentId)),
  ]);

  const joinedUsers = new Set(joins.map((j: { userId: string }) => j.userId));
  const tutorRows = reports.filter((r: any) => r.reporterId === tutorUserId);
  const tutorOverall = tutorRows.find((r: any) => r.studentId === null);
  const outcome = resolveAttendance({
    hasLink: Boolean(s.jitsiLinkUrl),
    tutorAnswer: (tutorOverall?.answer as TutorAnswer | undefined) ?? null,
    tutorJoined: joinedUsers.has(tutorUserId),
    durationMinutes: tutorOverall?.durationMinutes ?? null,
    plannedMinutes: Math.round((s.scheduledEnd.getTime() - s.scheduledStart.getTime()) / 60000),
    hasRecording: Boolean(s.recording && !s.recording.deletedAt),
    deadlinePassed: now.getTime() >= s.scheduledEnd.getTime() + ANSWER_WINDOW_HOURS * HOUR,
    students: members.map((m) => {
      const row = tutorRows.find((r: any) => r.studentId === m.studentId);
      const answers = reports.filter(
        (r: any) => r.studentId === m.studentId && r.reporterId !== tutorUserId,
      );
      const parentIds = parents
        .filter((p: Link) => p.studentId === m.studentId)
        .map((p: Link) => p.userId);
      return {
        studentId: m.studentId as string,
        joined:
          joinedUsers.has(m.student.userId) || parentIds.some((id: string) => joinedUsers.has(id)),
        answer: answers.length ? (answers[answers.length - 1].answer as StudentAnswer) : null,
        roll: row ? (row.answer as 'PRESENT' | 'ABSENT') : null,
      };
    }),
  });
  return applyOutcome(s, outcome, 'AUTO', now);
}

async function claim(s: LoadedSession, data: Record<string, unknown>) {
  const r = await prisma.scheduledSession.updateMany({
    where: { id: s.id, attendanceState: s.attendanceState },
    data: data as any,
  });
  return r.count === 1;
}

async function applyOutcome(s: LoadedSession, outcome: Outcome, actor: string, now: Date) {
  const from = s.attendanceState;
  if (outcome.kind === 'WAIT') return { state: from, changed: false, resolution: null };

  if (outcome.kind === 'REVIEW') {
    const ok = await claim(s, {
      attendanceState: 'NEEDS_REVIEW',
      attendanceReviewReason: outcome.reasons.join(','),
    });
    if (!ok) return { state: from, changed: false, resolution: null };
    await audit(s.id, null, 'NEEDS_REVIEW', from, 'NEEDS_REVIEW', outcome.reasons.join(','));
    await notifyAdmins(
      'Attendance needs review',
      'A class has conflicting attendance answers: ' + outcome.reasons.join(', '),
    );
    return { state: 'NEEDS_REVIEW', changed: true, resolution: null, reasons: outcome.reasons };
  }

  if (outcome.kind === 'UNRESOLVED') {
    const ok = await claim(s, {
      attendanceState: 'UNRESOLVED',
      attendanceResolution: outcome.resolution,
    });
    if (!ok) return { state: from, changed: false, resolution: null };
    await audit(s.id, null, 'UNRESOLVED', from, 'UNRESOLVED', outcome.resolution);
    return { state: 'UNRESOLVED', changed: true, resolution: outcome.resolution };
  }

  const ok = await claim(s, {
    attendanceState: 'RESOLVED',
    attendanceResolvedAt: now,
    attendanceResolvedBy: actor,
    attendanceResolution: outcome.resolution,
    attendanceReviewReason: null,
    status: outcome.classStatus,
  });
  if (!ok) return { state: from, changed: false, resolution: null };
  await applyConsequences(s, outcome);
  await audit(
    s.id,
    actor === 'AUTO' ? null : actor,
    'RESOLVED',
    from,
    'RESOLVED',
    outcome.resolution,
  );
  return { state: 'RESOLVED', changed: true, resolution: outcome.resolution, fault: outcome.fault };
}

/** Miss record (with its free make-up for a tutor miss) and notices. Failures go to the audit log. */
async function applyConsequences(s: LoadedSession, o: Extract<Outcome, { kind: 'RESOLVED' }>) {
  try {
    await awardClassAttendanceXP(s.id);
    await creditEarningForSession(s.id);
    await evaluateBadgesForCohort(s.cohortId);
    if (o.fault !== 'NONE') {
      const existing = await prisma.sessionMiss.findUnique({ where: { sessionId: s.id } });
      if (!existing) {
        if (o.fault === 'TUTOR') {
          await recordTutorCausedMiss(
            s.id,
            o.resolution === 'TECHNICAL' ? 'TECHNICAL_FAILURE' : 'NO_SHOW',
          );
        } else {
          await recordStudentCausedMiss(s.id, 'NO_SHOW');
        }
      }
    }
    const members = s.cohort.memberships as any[];
    const parents = await parentLinks(members.map((m) => m.studentId));
    const studentUsers = [
      ...members.map((m) => m.student.userId as string),
      ...parents.map((p) => p.userId),
    ];
    const tutorUser = s.cohort.tutor.userId as string;
    const when = s.scheduledStart.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const dispute = ' You can dispute this within ' + DISPUTE_WINDOW_HOURS + ' hours.';
    if (o.resolution.startsWith('ADMIN_')) {
      const decision = {
        NONE: 'The class was held.',
        TUTOR: 'It counts as a tutor miss. A free make-up class was added.',
        STUDENT: 'It counts as a student miss and is recorded as delivered.',
      }[o.fault];
      const title = 'Attendance review complete';
      const body = `An admin reviewed the class on ${when}. ${decision}`;
      await Promise.all([
        notify(
          studentUsers,
          'ATTENDANCE_REVIEW_RESOLVED',
          title,
          body,
          '/student/class-outcome/' + s.id,
        ),
        notify(
          [tutorUser],
          'ATTENDANCE_REVIEW_RESOLVED',
          title,
          body,
          '/tutor/conduct-class/' + s.id,
        ),
      ]);
    } else if (o.fault === 'TUTOR') {
      await notify(
        studentUsers,
        'MAKEUP_SCHEDULED',
        'Make-up class scheduled',
        'The class on ' +
          when +
          ' was missed by the tutor. A free make-up class was added.' +
          dispute,
        '/student/class-outcome/' + s.id,
      );
      await notify(
        [tutorUser],
        'CLASS_CANCELLED',
        'Class recorded as missed',
        'The class on ' + when + ' was recorded as a tutor miss.' + dispute,
        '/tutor/conduct-class/' + s.id,
      );
    } else if (o.fault === 'STUDENT') {
      await notify(
        studentUsers,
        'CLASS_CANCELLED',
        'Class recorded as missed',
        'The class on ' +
          when +
          ' was recorded as missed by the student. It counts as a delivered class, with no make-up.' +
          dispute,
        '/student/class-outcome/' + s.id,
      );
      await notify(
        [tutorUser],
        'CLASS_CANCELLED',
        'Student absent',
        'The class on ' + when + ' was recorded as a student absence. You are paid the full share.',
        '/tutor/conduct-class/' + s.id,
      );
    }
  } catch (error) {
    await audit(
      s.id,
      null,
      'CONSEQUENCE_ERROR',
      null,
      null,
      String((error as Error)?.message ?? error),
    ).catch(() => undefined);
  }
}

// ── Dispute ─────────────────────────────────────────────────────────────

export async function disputeOutcome(caller: Caller, sessionId: string, reason: string) {
  const s = await loadSession(sessionId);
  if (caller.role === 'TUTOR') {
    const tutor = await prisma.tutorProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!tutor || tutor.id !== s.cohort.tutorId)
      throw new ApiError(403, 'Not authorized for this class');
  } else if (caller.role === 'STUDENT') {
    await assertStudentCaller(caller, undefined, s.cohortId);
  } else if (caller.role === 'PARENT') {
    const links = await parentLinks(s.cohort.memberships.map((m: any) => m.studentId));
    if (!links.some((l: Link) => l.userId === caller.id))
      throw new ApiError(403, 'Not authorized for this class');
  } else {
    throw new ApiError(403, 'Not authorized for this class');
  }
  if (s.attendanceState !== 'RESOLVED' || !s.attendanceResolvedAt)
    throw new ApiError(409, 'There is no decided outcome to dispute');
  if (s.attendanceDisputedAt) throw new ApiError(409, 'This outcome was already disputed');
  if (Date.now() > s.attendanceResolvedAt.getTime() + DISPUTE_WINDOW_HOURS * HOUR) {
    throw new ApiError(400, 'The ' + DISPUTE_WINDOW_HOURS + ' hour dispute window has closed');
  }
  const ok = await claim(s, {
    attendanceState: 'NEEDS_REVIEW',
    attendanceReviewReason: 'DISPUTE',
    attendanceDisputedAt: new Date(),
    attendanceDisputedById: caller.id,
    attendanceDisputeReason: reason,
  });
  if (!ok) throw new ApiError(409, 'This outcome was just changed. Reload and try again');
  await audit(sessionId, caller.id, 'DISPUTED', 'RESOLVED', 'NEEDS_REVIEW', reason);
  await notifyAdmins(
    'Attendance outcome disputed',
    'A class outcome was disputed: ' + reason.slice(0, 120),
  );
  return { state: 'NEEDS_REVIEW' };
}

// ── Admin ───────────────────────────────────────────────────────────────

const ADMIN_OUTCOMES = {
  HELD: { classStatus: 'COMPLETED', fault: 'NONE', resolution: 'ADMIN_HELD' },
  TUTOR_MISS: { classStatus: 'MISSED', fault: 'TUTOR', resolution: 'ADMIN_TUTOR_MISS' },
  STUDENT_MISS: { classStatus: 'COMPLETED', fault: 'STUDENT', resolution: 'ADMIN_STUDENT_MISS' },
} as const;

/** Undo an earlier automatic outcome: remove its miss and cancel an unused make-up. */
async function revertConsequences(sessionId: string) {
  const makeups = await prisma.scheduledSession.findMany({
    where: { makeupForSessionId: sessionId },
  });
  if (makeups.some((m: any) => !['SCHEDULED', 'CANCELLED'].includes(m.status))) {
    throw new ApiError(
      409,
      'The make-up class was already used, so this outcome cannot be reversed',
    );
  }
  for (const m of makeups) {
    if (m.status === 'SCHEDULED')
      await prisma.scheduledSession.update({ where: { id: m.id }, data: { status: 'CANCELLED' } });
  }
  await prisma.sessionMiss.deleteMany({ where: { sessionId } });
}

export async function adminResolve(
  admin: Caller,
  sessionId: string,
  body: { outcome: keyof typeof ADMIN_OUTCOMES; note: string },
) {
  const s = await loadSession(sessionId);
  const now = new Date();
  if (now < s.scheduledEnd) throw new ApiError(400, 'The class has not ended yet');
  if (s.attendanceState === 'RESOLVED') {
    const age = now.getTime() - (s.attendanceResolvedAt?.getTime() ?? 0);
    if (age > OVERRIDE_WINDOW_DAYS * 24 * HOUR)
      throw new ApiError(400, 'The ' + OVERRIDE_WINDOW_DAYS + ' day override window has closed');
  }
  await revertConsequences(sessionId);
  const o = ADMIN_OUTCOMES[body.outcome];
  const outcome: Outcome = {
    kind: 'RESOLVED',
    classStatus: o.classStatus,
    fault: o.fault,
    resolution: o.resolution,
    absentStudentIds: [],
  };
  const from = s.attendanceState;
  const ok = await claim(s, {
    attendanceState: 'RESOLVED',
    attendanceResolvedAt: now,
    attendanceResolvedBy: admin.id,
    attendanceResolution: o.resolution,
    attendanceReviewReason: null,
    status: o.classStatus,
  });
  if (!ok) throw new ApiError(409, 'This class was just changed. Reload and try again');
  await applyConsequences(s, outcome);
  await audit(
    sessionId,
    admin.id,
    'ADMIN_RESOLVED',
    from,
    'RESOLVED',
    body.outcome + ': ' + body.note,
  );
  return { state: 'RESOLVED', resolution: o.resolution };
}

function toPositiveInt(v: unknown, fallback: number) {
  const n = Number.parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

/** Admin queue: only conflicts, disputes and unresolved classes, each with its evidence. */
export async function listAttendanceQueue(q: any = {}) {
  const state = q.state === 'NEEDS_REVIEW' || q.state === 'UNRESOLVED' ? q.state : undefined;
  const where: any = { attendanceState: state ?? { in: ['NEEDS_REVIEW', 'UNRESOLVED'] } };
  const page = toPositiveInt(q.page, 1);
  const limit = Math.min(toPositiveInt(q.limit, 20), 100);
  const [rows, total] = await Promise.all([
    prisma.scheduledSession.findMany({
      where,
      orderBy: { scheduledEnd: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        joins: { select: { userId: true, joinedAt: true } },
        attendanceReports: {
          select: {
            reporterId: true,
            studentId: true,
            answer: true,
            durationMinutes: true,
            reason: true,
            updatedAt: true,
          },
        },
        recording: { select: { id: true } },
        cohort: {
          select: {
            format: true,
            subject: { select: { name: true } },
            tutor: { select: { userId: true, user: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.scheduledSession.count({ where }),
  ]);
  const ids = new Set<string>();
  for (const r of rows as any[]) {
    r.joins.forEach((j: any) => ids.add(j.userId));
    r.attendanceReports.forEach((a: any) => ids.add(a.reporterId));
  }
  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true, role: true },
  });
  const who = new Map(users.map((u: any) => [u.id, { name: u.name ?? u.role, role: u.role }]));
  const items = (rows as any[]).map((r) => ({
    sessionId: r.id,
    scheduledStart: r.scheduledStart,
    scheduledEnd: r.scheduledEnd,
    status: r.status,
    subjectName: r.cohort.subject?.name ?? null,
    format: r.cohort.format,
    tutorName: r.cohort.tutor?.user?.name ?? null,
    hasLink: Boolean(r.jitsiLinkUrl),
    hasRecording: Boolean(r.recording),
    state: r.attendanceState,
    reviewReason: r.attendanceReviewReason,
    resolution: r.attendanceResolution,
    disputeReason: r.attendanceDisputeReason,
    actualDurationMinutes: r.actualDurationMinutes,
    joins: r.joins.map((j: any) => ({ ...(who.get(j.userId) ?? {}), joinedAt: j.joinedAt })),
    answers: r.attendanceReports.map((a: any) => ({
      ...(who.get(a.reporterId) ?? {}),
      studentId: a.studentId,
      answer: a.answer,
      durationMinutes: a.durationMinutes,
      reason: a.reason,
    })),
  }));
  return { items, page, limit, total };
}

// ── Participant views (used by the prompts in step 5) ───────────────────

async function firstLinkedMember(caller: Caller, s: LoadedSession) {
  const links = await parentLinks(s.cohort.memberships.map((m: any) => m.studentId));
  const parent = await prisma.parentProfile.findUnique({
    where: { userId: caller.id },
    select: { id: true },
  });
  const rels = parent
    ? await prisma.parentStudentRelationship.findMany({
        where: { parentId: parent.id, status: 'ACTIVE' },
        select: { studentId: true },
      })
    : [];
  const mine = rels.map((r: any) => r.studentId as string);
  return links.map((l: Link) => l.studentId).find((id: string) => mine.includes(id));
}

export async function getMyAttendance(caller: Caller, sessionId: string) {
  const s = await loadSession(sessionId);
  const now = new Date();
  const ended = now >= s.scheduledEnd;
  const base = {
    sessionId,
    state: s.attendanceState,
    resolution: s.attendanceResolution,
    ended,
    answerDeadline: new Date(s.scheduledEnd.getTime() + ANSWER_WINDOW_HOURS * HOUR),
    canDispute:
      s.attendanceState === 'RESOLVED' &&
      !s.attendanceDisputedAt &&
      !!s.attendanceResolvedAt &&
      now.getTime() <= s.attendanceResolvedAt.getTime() + DISPUTE_WINDOW_HOURS * HOUR,
  };
  if (caller.role === 'TUTOR') {
    const tutor = await prisma.tutorProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!tutor || tutor.id !== s.cohort.tutorId)
      throw new ApiError(403, 'Not authorized for this class');
    const mine = await prisma.attendanceReport.findMany({
      where: { sessionId, reporterId: caller.id },
    });
    return {
      ...base,
      canAnswer: ended && s.attendanceState === 'OPEN',
      myAnswer: mine.find((r: any) => r.studentId === null)?.answer ?? null,
      roster: s.cohort.memberships.map((m: any) => ({
        studentId: m.studentId,
        name: m.student.user?.name ?? 'Student',
        roll: mine.find((r: any) => r.studentId === m.studentId)?.answer ?? null,
      })),
    };
  }
  const studentId = await assertStudentCaller(
    caller,
    caller.role === 'PARENT' ? await firstLinkedMember(caller, s) : undefined,
    s.cohortId,
  );
  const mine = await prisma.attendanceReport.findFirst({
    where: { sessionId, studentId, reporterId: { not: s.cohort.tutor.userId } },
    orderBy: { updatedAt: 'desc' },
  });
  const makeup = await prisma.scheduledSession.findFirst({
    where: { makeupForSessionId: sessionId, cohortId: s.cohortId, status: { not: 'CANCELLED' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, scheduledStart: true, scheduledEnd: true },
  });
  return {
    ...base,
    studentId,
    originalClass: {
      subjectName: s.cohort.subject.name,
      tutorName: s.cohort.tutor.user.name,
      scheduledStart: s.scheduledStart,
      scheduledEnd: s.scheduledEnd,
    },
    makeup,
    canAnswer: ended && s.attendanceState === 'OPEN',
    myAnswer: mine?.answer ?? null,
  };
}

/** Ended classes in the last 7 days where this caller still owes an answer. */
export async function listPendingAttendance(caller: Caller) {
  const since = new Date(Date.now() - 7 * 24 * HOUR);
  const base: any = {
    attendanceState: 'OPEN',
    scheduledEnd: { lt: new Date(), gte: since },
    status: { in: EVALUATED_STATUSES },
  };
  if (caller.role === 'TUTOR') {
    const tutor = await prisma.tutorProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!tutor) return { sessions: [] };
    const rows = await prisma.scheduledSession.findMany({
      where: {
        ...base,
        cohort: { tutorId: tutor.id },
        attendanceReports: { none: { reporterId: caller.id, studentId: null } },
      },
      orderBy: { scheduledEnd: 'desc' },
      include: { cohort: { select: { subject: { select: { name: true } } } } },
    });
    return {
      sessions: rows.map((r: any) => ({
        id: r.id,
        scheduledStart: r.scheduledStart,
        scheduledEnd: r.scheduledEnd,
        subjectName: r.cohort.subject?.name ?? null,
        studentId: null,
      })),
    };
  }
  let studentIds: string[] = [];
  if (caller.role === 'STUDENT') {
    const sp = await prisma.studentProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    studentIds = sp ? [sp.id] : [];
  } else {
    const parent = await prisma.parentProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    const rels = parent
      ? await prisma.parentStudentRelationship.findMany({
          where: { parentId: parent.id, status: 'ACTIVE' },
          select: { studentId: true },
        })
      : [];
    studentIds = rels.map((r: any) => r.studentId as string);
  }
  const out: any[] = [];
  for (const studentId of studentIds) {
    const rows = await prisma.scheduledSession.findMany({
      where: {
        ...base,
        cohort: { memberships: { some: { studentId, ...PAID_MEMBERSHIP } } },
        attendanceReports: { none: { studentId } },
      },
      orderBy: { scheduledEnd: 'desc' },
      include: { cohort: { select: { subject: { select: { name: true } } } } },
    });
    for (const r of rows as any[]) {
      out.push({
        id: r.id,
        scheduledStart: r.scheduledStart,
        scheduledEnd: r.scheduledEnd,
        subjectName: r.cohort.subject?.name ?? null,
        studentId,
      });
    }
  }
  return { sessions: out };
}

// ── Job support (called by src/jobs/attendanceCheck.job.ts) ─────────────
export const PROMPT_AFTER_MINUTES = 10;
export const REMINDER_AFTER_HOURS = 2;

async function awaitingAnswer(sessionId: string) {
  const s = await loadSession(sessionId);
  const reports = await prisma.attendanceReport.findMany({
    where: { sessionId },
    select: { reporterId: true, studentId: true },
  });
  const tutorUserId = s.cohort.tutor.userId as string;
  const tutorDone = reports.some((r: any) => r.reporterId === tutorUserId && r.studentId === null);
  const members = s.cohort.memberships as any[];
  const parents = await parentLinks(members.map((m) => m.studentId));
  const answered = new Set(
    reports
      .filter((r: any) => r.reporterId !== tutorUserId && r.studentId)
      .map((r: any) => r.studentId as string),
  );
  const pending = members.filter((m) => !answered.has(m.studentId));
  const pendingIds = new Set(pending.map((m) => m.studentId as string));
  return {
    tutor: tutorDone ? [] : [tutorUserId],
    students: [
      ...pending.map((m) => m.student.userId as string),
      ...parents.filter((p: Link) => pendingIds.has(p.studentId)).map((p: Link) => p.userId),
    ],
  };
}

async function sendAttendanceNotice(sessionId: string, kind: 'prompt' | 'reminder') {
  const w = await awaitingAnswer(sessionId);
  const title =
    kind === 'prompt' ? 'How did your class go?' : 'Reminder: please confirm your class';
  const tail =
    ' It takes one tap. Answers are accepted for ' +
    ANSWER_WINDOW_HOURS +
    ' hours after the class ends.';
  await notify(
    w.tutor,
    'CLASS_REMINDER',
    title,
    'Tell us whether the class was held.' + tail,
    '/tutor/classes',
  );
  await notify(
    w.students,
    'CLASS_REMINDER',
    title,
    'Tell us whether you attended.' + tail,
    '/student/upcoming-classes',
  );
}

/**
 * One scan: decide every ended class that can be decided, then send the +10 min prompt and the
 * +2 h reminder. Idempotent: resolveSession claims the state and the two timestamps are claimed
 * with updateMany, so overlapping scans never double-send.
 */
export async function runAttendanceCycle(now: Date = new Date()) {
  const due = await prisma.scheduledSession.findMany({
    where: {
      attendanceState: 'OPEN',
      status: { in: EVALUATED_STATUSES },
      scheduledEnd: { lte: now },
    },
    select: {
      id: true,
      scheduledEnd: true,
      attendancePromptedAt: true,
      attendanceRemindedAt: true,
    },
    orderBy: { scheduledEnd: 'asc' },
    take: 200,
  });
  const result = { checked: due.length, decided: 0, prompted: 0, reminded: 0 };
  for (const row of due) {
    try {
      const r = await resolveSession(row.id, { now });
      if (r.changed) {
        result.decided++;
        continue;
      }
      const sinceEnd = now.getTime() - row.scheduledEnd.getTime();
      if (!row.attendancePromptedAt && sinceEnd >= PROMPT_AFTER_MINUTES * 60 * 1000) {
        const c = await prisma.scheduledSession.updateMany({
          where: { id: row.id, attendancePromptedAt: null },
          data: { attendancePromptedAt: now },
        });
        if (c.count === 1) {
          await sendAttendanceNotice(row.id, 'prompt');
          result.prompted++;
        }
      } else if (
        row.attendancePromptedAt &&
        !row.attendanceRemindedAt &&
        sinceEnd >= REMINDER_AFTER_HOURS * HOUR &&
        now.getTime() - row.attendancePromptedAt.getTime() >= HOUR
      ) {
        const c = await prisma.scheduledSession.updateMany({
          where: { id: row.id, attendanceRemindedAt: null },
          data: { attendanceRemindedAt: now },
        });
        if (c.count === 1) {
          await sendAttendanceNotice(row.id, 'reminder');
          result.reminded++;
        }
      }
    } catch {
      /* one bad session must not stop the scan */
    }
  }
  return result;
}
