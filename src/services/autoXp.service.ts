import { prisma } from '../config/db.js';
import logger from '../utils/logger.js';
import { awardXP } from './xp.service.js';
import { evaluateStudentBadges } from './badgeEngine.js';

// Awards XP at most once per (student, reason, key). The key (session or attempt id) is stored in the ledger note.
async function awardOnce(
  studentId: string,
  reason: 'CLASS_ATTENDED' | 'ASSESSMENT_COMPLETED',
  key: string,
) {
  const done = await prisma.xPLedgerEntry.findFirst({
    where: { studentId, reason, note: key },
    select: { id: true },
  });
  if (done) return false;
  const entry = await awardXP(studentId, undefined, reason);
  await prisma.xPLedgerEntry.update({ where: { id: entry.id }, data: { note: key } });
  return true;
}

/** +20 XP for every student of the cohort who attended this completed class. */
export async function awardClassAttendanceXP(sessionId: string) {
  try {
    const session = await prisma.scheduledSession.findUnique({
      where: { id: sessionId },
      select: {
        status: true,
        cohort: { select: { memberships: { select: { studentId: true } } } },
      },
    });
    if (!session || session.status !== 'COMPLETED') return;
    for (const { studentId } of session.cohort.memberships) {
      const student = await prisma.studentProfile.findUnique({
        where: { id: studentId },
        select: { userId: true },
      });
      if (!student) continue;
      const [joined, reported] = await Promise.all([
        prisma.sessionJoin.findFirst({
          where: { sessionId, userId: student.userId },
          select: { userId: true },
        }),
        prisma.attendanceReport.findFirst({
          where: { sessionId, studentId, answer: { in: ['ATTENDED', 'PRESENT'] } },
          select: { id: true },
        }),
      ]);
      if (joined || reported) await awardOnce(studentId, 'CLASS_ATTENDED', sessionId);
    }
  } catch (error) {
    logger.error(error, 'Class attendance XP failed');
  }
}

export async function awardQuizXPForAttempt(studentId: string, attemptId: string) {
  return awardOnce(studentId, 'ASSESSMENT_COMPLETED', attemptId);
}

/** +15 XP for the first attempt on a quiz; retakes only re-check badges. */
export async function awardQuizXPIfFirst(
  studentId: string,
  quizId: string,
  cohortMembershipId: string,
  attemptId: string,
) {
  try {
    const earlier = await prisma.assessmentAttempt.count({
      where: { quizId, cohortMembershipId, id: { not: attemptId } },
    });
    if (earlier === 0) {
      await awardQuizXPForAttempt(studentId, attemptId);
      return;
    }
  } catch (error) {
    logger.error(error, 'Quiz XP failed');
  }
  await evaluateStudentBadges(studentId);
}
