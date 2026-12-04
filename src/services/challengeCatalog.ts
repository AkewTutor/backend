import { prisma } from '../config/db.js';
import logger from '../utils/logger.js';
import { evaluateStudentBadges } from './badgeEngine.js';

export type ChallengeMetric = 'classes' | 'quizzes' | 'xp';
export interface ChallengeDef {
  title: string;
  description: string;
  period: 'WEEKLY' | 'MONTHLY';
  metric: ChallengeMetric;
  target: number;
}

// Built-in challenges. The title is the key; admins can only activate or deactivate them.
export const CHALLENGE_CATALOG: ChallengeDef[] = [
  {
    title: 'Weekly Classes',
    description: 'Attend 3 classes this week.',
    period: 'WEEKLY',
    metric: 'classes',
    target: 3,
  },
  {
    title: 'Weekly Quizzes',
    description: 'Submit 2 quizzes this week.',
    period: 'WEEKLY',
    metric: 'quizzes',
    target: 2,
  },
  {
    title: 'Weekly XP',
    description: 'Earn 100 XP this week.',
    period: 'WEEKLY',
    metric: 'xp',
    target: 100,
  },
  {
    title: 'Monthly Classes',
    description: 'Attend 10 classes this month.',
    period: 'MONTHLY',
    metric: 'classes',
    target: 10,
  },
  {
    title: 'Monthly Quizzes',
    description: 'Submit 6 quizzes this month.',
    period: 'MONTHLY',
    metric: 'quizzes',
    target: 6,
  },
  {
    title: 'Monthly XP',
    description: 'Earn 400 XP this month.',
    period: 'MONTHLY',
    metric: 'xp',
    target: 400,
  },
];

const DAY = 86400000;

export function currentWindow(period: 'WEEKLY' | 'MONTHLY', now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (period === 'WEEKLY') {
    const sinceMonday = (now.getUTCDay() + 6) % 7;
    const start = new Date(Date.UTC(y, m, now.getUTCDate() - sinceMonday));
    return { start, end: new Date(start.getTime() + 7 * DAY - 1) };
  }
  return { start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m + 1, 1) - 1) };
}

/** Creates this week's / month's instance of every built-in challenge. A new instance inherits the active flag. */
export async function ensureChallengeCatalog(now = new Date()) {
  const admin = await prisma.user.findFirst({ where: { role: 'ADMIN' }, select: { id: true } });
  if (!admin) return;
  for (const def of CHALLENGE_CATALOG) {
    const { start, end } = currentWindow(def.period, now);
    const exists = await prisma.challenge.findFirst({
      where: { title: def.title, period: def.period, startsAt: start },
      select: { id: true },
    });
    if (exists) continue;
    const latest = await prisma.challenge.findFirst({
      where: { title: def.title },
      orderBy: { startsAt: 'desc' },
      select: { isActive: true },
    });
    await prisma.challenge.create({
      data: {
        title: def.title,
        description: def.description,
        period: def.period,
        startsAt: start,
        endsAt: end,
        targetValue: def.target,
        createdById: admin.id,
        isActive: latest?.isActive ?? true,
      },
    });
  }
}

async function measure(
  metric: ChallengeMetric,
  studentId: string,
  userId: string,
  from: Date,
  to: Date,
) {
  if (metric === 'classes') {
    return prisma.scheduledSession.count({
      where: {
        status: 'COMPLETED',
        scheduledStart: { gte: from, lte: to },
        cohort: { memberships: { some: { studentId } } },
        OR: [
          { joins: { some: { userId } } },
          { attendanceReports: { some: { studentId, answer: { in: ['ATTENDED', 'PRESENT'] } } } },
        ],
      },
    });
  }
  if (metric === 'quizzes') {
    return prisma.assessmentAttempt.count({
      where: {
        supersededAt: null,
        cohortMembership: { studentId },
        submittedAt: { gte: from, lte: to },
      },
    });
  }
  const xp = await prisma.xPLedgerEntry.aggregate({
    where: { studentId, createdAt: { gte: from, lte: to } },
    _sum: { amount: true },
  });
  return Math.max(0, xp._sum.amount ?? 0);
}

/** Recomputes the student's progress for every active challenge in its current period. */
export async function syncStudentChallengeProgress(studentId: string) {
  try {
    const student = await prisma.studentProfile.findUnique({
      where: { id: studentId },
      select: { userId: true },
    });
    if (!student) return;
    const now = new Date();
    const active = await prisma.challenge.findMany({
      where: {
        isActive: true,
        startsAt: { lte: now },
        endsAt: { gte: now },
        title: { in: CHALLENGE_CATALOG.map((d) => d.title) },
      },
    });
    let newlyCompleted = false;
    for (const ch of active) {
      const def = CHALLENGE_CATALOG.find((d) => d.title === ch.title);
      if (!def) continue;
      const value = await measure(def.metric, studentId, student.userId, ch.startsAt, ch.endsAt);
      const existing = await prisma.challengeProgress.findUnique({
        where: { studentId_challengeId: { studentId, challengeId: ch.id } },
      });
      const completedAt = existing?.completedAt ?? (value >= ch.targetValue ? now : null);
      if (!existing?.completedAt && completedAt) {
        newlyCompleted = true;
        const paid = await prisma.xPLedgerEntry.findFirst({
          where: { studentId, reason: 'CHALLENGE_COMPLETED', note: ch.id },
          select: { id: true },
        });
        if (!paid) {
          await prisma.xPLedgerEntry.create({
            data: {
              studentId,
              amount: ch.period === 'MONTHLY' ? 100 : 30,
              reason: 'CHALLENGE_COMPLETED',
              note: ch.id,
            },
          });
        }
      }
      await prisma.challengeProgress.upsert({
        where: { studentId_challengeId: { studentId, challengeId: ch.id } },
        update: { progressValue: value, completedAt },
        create: { studentId, challengeId: ch.id, progressValue: value, completedAt },
      });
    }
    if (newlyCompleted) await evaluateStudentBadges(studentId);
  } catch (error) {
    logger.error(error, 'Challenge progress sync failed');
  }
}
