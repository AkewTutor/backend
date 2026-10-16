import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { assertAccountStatusAllowsAccess } from './studentProfile.service.js';

// #47 attendance. Step 2: Join click log. Later steps add reports and resolution here.
export const JOIN_OPENS_MINUTES_BEFORE = 15;
const JOINABLE_STATUSES = ['SCHEDULED', 'RESCHEDULED'];
const DEDUPE_MS = 2 * 60 * 1000;
const PAID_MEMBERSHIP = {
  billingCycleAnchorDate: { not: null },
  status: { not: 'ENDED' },
} as const;

type Caller = { id: string; role: string };

async function assertCanJoin(caller: Caller, cohortId: string, tutorId: string) {
  if (caller.role === 'TUTOR') {
    const tutor = await prisma.tutorProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!tutor || tutor.id !== tutorId)
      throw new ApiError(403, 'Not authorized to join this class');
    return;
  }

  let studentIds: string[] = [];
  if (caller.role === 'STUDENT') {
    const student = await prisma.studentProfile.findUnique({
      where: { userId: caller.id },
      select: { id: true },
    });
    if (!student) throw new ApiError(403, 'Not authorized to join this class');
    await assertAccountStatusAllowsAccess(student.id);
    studentIds = [student.id];
  } else if (caller.role === 'PARENT') {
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
    studentIds = rels.map((r: { studentId: string }) => r.studentId);
  } else {
    throw new ApiError(403, 'Not authorized to join this class');
  }

  const membership = studentIds.length
    ? await prisma.cohortMembership.findFirst({
        where: { cohortId, studentId: { in: studentIds }, ...PAID_MEMBERSHIP },
        select: { id: true },
      })
    : null;
  if (!membership) throw new ApiError(403, 'Not authorized to join this class');
}

export async function joinSession(caller: Caller, sessionId: string) {
  const session = await prisma.scheduledSession.findUnique({
    where: { id: sessionId },
    include: { cohort: { select: { tutorId: true } } },
  });
  if (!session) throw new ApiError(404, 'Session not found');

  await assertCanJoin(caller, session.cohortId, session.cohort.tutorId);

  if (!JOINABLE_STATUSES.includes(session.status)) {
    throw new ApiError(409, 'This class is not open to join');
  }
  if (!session.jitsiLinkUrl) {
    throw new ApiError(409, 'The tutor has not submitted the class link yet');
  }

  const now = new Date();
  const opensAt = new Date(
    session.scheduledStart.getTime() - JOIN_OPENS_MINUTES_BEFORE * 60 * 1000,
  );
  if (now < opensAt) {
    throw new ApiError(
      400,
      'Joining opens ' + JOIN_OPENS_MINUTES_BEFORE + ' minutes before the class starts',
    );
  }
  if (now > session.scheduledEnd) throw new ApiError(400, 'This class has already ended');

  // A double click or refresh within 2 minutes is one join.
  const recent = await prisma.sessionJoin.findFirst({
    where: {
      sessionId,
      userId: caller.id,
      linkUsed: session.jitsiLinkUrl,
      joinedAt: { gte: new Date(now.getTime() - DEDUPE_MS) },
    },
    select: { id: true },
  });
  if (!recent) {
    await prisma.sessionJoin.create({
      data: { sessionId, userId: caller.id, linkUsed: session.jitsiLinkUrl, joinedAt: now },
    });
  }

  return { jitsiLinkUrl: session.jitsiLinkUrl, joinedAt: now };
}
