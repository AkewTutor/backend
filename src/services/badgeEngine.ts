import { prisma } from '../config/db.js';
import logger from '../utils/logger.js';
import {
  STUDENT_BADGES,
  TUTOR_BADGES,
  type BadgeDef,
  type StudentMetric,
  type TutorMetric,
} from './badgeCatalog.js';

export type StudentMetrics = Record<StudentMetric, number>;
export type TutorMetrics = Record<TutorMetric, number>;

/** Creates missing built-in badges and refreshes their text. Never changes isActive. */
export async function ensureBadgeCatalog() {
  for (const def of [...STUDENT_BADGES, ...TUTOR_BADGES]) {
    const data = {
      description: def.description,
      category: def.category,
      criteriaDescription: def.criteria,
    };
    const existing = await prisma.badge.findFirst({ where: { name: def.name } });
    if (existing) {
      await prisma.badge.update({ where: { id: existing.id }, data });
    } else {
      await prisma.badge.create({ data: { name: def.name, ...data } });
    }
  }
}

export async function getStudentMetrics(studentId: string): Promise<StudentMetrics | null> {
  const student = await prisma.studentProfile.findUnique({
    where: { id: studentId },
    select: { userId: true },
  });
  if (!student) return null;

  const [classesAttended, attempts, streak, xp, challengesCompleted] = await Promise.all([
    prisma.scheduledSession.count({
      where: {
        status: 'COMPLETED',
        cohort: { memberships: { some: { studentId } } },
        OR: [
          { joins: { some: { userId: student.userId } } },
          { attendanceReports: { some: { studentId, answer: { in: ['ATTENDED', 'PRESENT'] } } } },
        ],
      },
    }),
    prisma.assessmentAttempt.findMany({
      where: { supersededAt: null, cohortMembership: { studentId } },
      select: { score: true, total: true },
    }),
    prisma.streak.findUnique({ where: { studentId }, select: { longestStreakDays: true } }),
    prisma.xPLedgerEntry.aggregate({ where: { studentId }, _sum: { amount: true } }),
    prisma.challengeProgress.count({ where: { studentId, completedAt: { not: null } } }),
  ]);

  return {
    classesAttended,
    quizzesSubmitted: attempts.length,
    perfectQuizzes: attempts.filter((a) => a.total > 0 && a.score === a.total).length,
    highScoreQuizzes: attempts.filter((a) => a.total > 0 && a.score / a.total >= 0.8).length,
    longestStreak: streak?.longestStreakDays ?? 0,
    totalXP: xp._sum.amount ?? 0,
    challengesCompleted,
  };
}

export async function getTutorMetrics(tutorId: string): Promise<TutorMetrics> {
  const [sessionsTaught, groupSessionsTaught, materialsShared, recordingsUploaded] =
    await Promise.all([
      prisma.scheduledSession.count({ where: { status: 'COMPLETED', cohort: { tutorId } } }),
      prisma.scheduledSession.count({
        where: { status: 'COMPLETED', cohort: { tutorId, format: { not: 'ONE_TO_ONE' } } },
      }),
      prisma.libraryMaterial.count({ where: { uploadedByTutorId: tutorId, removedAt: null } }),
      prisma.recording.count({ where: { deletedAt: null, session: { cohort: { tutorId } } } }),
    ]);
  return { sessionsTaught, groupSessionsTaught, materialsShared, recordingsUploaded };
}

function earnedNames<M extends string>(defs: BadgeDef<M>[], metrics: Record<M, number>) {
  return defs.filter((d) => metrics[d.metric] >= d.threshold).map((d) => d.name);
}

/** Awards every active, earned, not-yet-held student badge. Never throws. Returns how many were new. */
export async function evaluateStudentBadges(studentId: string): Promise<number> {
  try {
    const metrics = await getStudentMetrics(studentId);
    if (!metrics) return 0;
    const names = earnedNames(STUDENT_BADGES, metrics);
    if (names.length === 0) return 0;
    const badges = await prisma.badge.findMany({
      where: { name: { in: names }, category: 'STUDENT', isActive: true },
      select: { id: true },
    });
    if (badges.length === 0) return 0;
    const result = await prisma.studentBadge.createMany({
      data: badges.map((b) => ({ studentId, badgeId: b.id })),
      skipDuplicates: true,
    });
    return result.count;
  } catch (error) {
    logger.error(error, 'Student badge evaluation failed');
    return 0;
  }
}

/** Awards every active, earned, not-yet-held tutor badge. Never throws. Returns how many were new. */
export async function evaluateTutorBadges(tutorId: string): Promise<number> {
  try {
    const metrics = await getTutorMetrics(tutorId);
    const names = earnedNames(TUTOR_BADGES, metrics);
    if (names.length === 0) return 0;
    const badges = await prisma.badge.findMany({
      where: { name: { in: names }, category: 'TUTOR', isActive: true },
      select: { id: true },
    });
    if (badges.length === 0) return 0;
    const result = await prisma.tutorBadge.createMany({
      data: badges.map((b) => ({ tutorId, badgeId: b.id })),
      skipDuplicates: true,
    });
    return result.count;
  } catch (error) {
    logger.error(error, 'Tutor badge evaluation failed');
    return 0;
  }
}

/** Re-checks the tutor and every student of one cohort (after a class is resolved). Never throws. */
export async function evaluateBadgesForCohort(cohortId: string) {
  try {
    const cohort = await prisma.cohort.findUnique({
      where: { id: cohortId },
      select: { tutorId: true, memberships: { select: { studentId: true } } },
    });
    if (!cohort) return;
    await evaluateTutorBadges(cohort.tutorId);
    for (const m of cohort.memberships) await evaluateStudentBadges(m.studentId);
  } catch (error) {
    logger.error(error, 'Cohort badge evaluation failed');
  }
}

/** One-off: awards everything already earned by existing data. */
export async function backfillAllBadges() {
  const students = await prisma.studentProfile.findMany({ select: { id: true } });
  const tutors = await prisma.tutorProfile.findMany({ select: { id: true } });
  let awarded = 0;
  for (const st of students) awarded += await evaluateStudentBadges(st.id);
  for (const tu of tutors) awarded += await evaluateTutorBadges(tu.id);
  return { students: students.length, tutors: tutors.length, awarded };
}
