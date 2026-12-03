import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    badge: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    studentProfile: { findUnique: vi.fn(), findMany: vi.fn() },
    tutorProfile: { findMany: vi.fn() },
    scheduledSession: { count: vi.fn() },
    assessmentAttempt: { findMany: vi.fn() },
    streak: { findUnique: vi.fn() },
    xPLedgerEntry: { aggregate: vi.fn() },
    challengeProgress: { count: vi.fn() },
    libraryMaterial: { count: vi.fn() },
    recording: { count: vi.fn() },
    studentBadge: { createMany: vi.fn() },
    tutorBadge: { createMany: vi.fn() },
    cohort: { findUnique: vi.fn() },
  },
}));
vi.mock('../../src/utils/logger.js', () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { prisma } from '../../src/config/db.js';
import { STUDENT_BADGES, TUTOR_BADGES } from '../../src/services/badgeCatalog.js';
import {
  ensureBadgeCatalog,
  evaluateBadgesForCohort,
  evaluateStudentBadges,
  evaluateTutorBadges,
} from '../../src/services/badgeEngine.js';

const p = prisma as any;

function studentData(over: {
  attended?: number;
  attempts?: any[];
  streak?: number;
  xp?: number;
  done?: number;
}) {
  p.studentProfile.findUnique.mockResolvedValue({ userId: 'u1' });
  p.scheduledSession.count.mockResolvedValue(over.attended ?? 0);
  p.assessmentAttempt.findMany.mockResolvedValue(over.attempts ?? []);
  p.streak.findUnique.mockResolvedValue(over.streak ? { longestStreakDays: over.streak } : null);
  p.xPLedgerEntry.aggregate.mockResolvedValue({ _sum: { amount: over.xp ?? null } });
  p.challengeProgress.count.mockResolvedValue(over.done ?? 0);
  p.studentBadge.createMany.mockResolvedValue({ count: 1 });
}

beforeEach(() => {
  vi.clearAllMocks();
  p.badge.findMany.mockResolvedValue([{ id: 'b1' }]);
});

describe('badge catalog', () => {
  it('has unique names and positive thresholds', () => {
    const all = [...STUDENT_BADGES, ...TUTOR_BADGES];
    expect(new Set(all.map((b) => b.name)).size).toBe(all.length);
    expect(all.every((b) => b.threshold > 0)).toBe(true);
  });
});

describe('ensureBadgeCatalog', () => {
  it('creates missing badges and refreshes existing ones without touching isActive', async () => {
    p.badge.findFirst.mockImplementation(async ({ where }: any) =>
      where.name === 'First Class' ? { id: 'existing' } : null,
    );
    await ensureBadgeCatalog();

    const total = STUDENT_BADGES.length + TUTOR_BADGES.length;
    expect(p.badge.update).toHaveBeenCalledTimes(1);
    expect(p.badge.create).toHaveBeenCalledTimes(total - 1);
    const updateData = p.badge.update.mock.calls[0][0].data;
    expect(updateData).not.toHaveProperty('isActive');
  });
});

describe('evaluateStudentBadges', () => {
  it('awards only active STUDENT badges the student has earned', async () => {
    studentData({ attended: 10 });
    const count = await evaluateStudentBadges('s1');

    expect(count).toBe(1);
    const where = p.badge.findMany.mock.calls[0][0].where;
    expect(where.isActive).toBe(true);
    expect(where.category).toBe('STUDENT');
    expect(where.name.in).toEqual(['First Class', 'Regular Learner']);
    expect(p.studentBadge.createMany).toHaveBeenCalledWith({
      data: [{ studentId: 's1', badgeId: 'b1' }],
      skipDuplicates: true,
    });
  });

  it('awards quiz badges from attempts (perfect score, 80 percent or more)', async () => {
    studentData({
      attempts: [
        { score: 5, total: 5 },
        { score: 4, total: 5 },
        { score: 1, total: 5 },
      ],
    });
    await evaluateStudentBadges('s1');
    const names = p.badge.findMany.mock.calls[0][0].where.name.in;
    expect(names).toEqual(['First Quiz', 'Perfect Score']);
  });

  it('awards streak and XP badges', async () => {
    studentData({ streak: 7, xp: 100 });
    await evaluateStudentBadges('s1');
    const names = p.badge.findMany.mock.calls[0][0].where.name.in;
    expect(names).toEqual(['Getting Started', 'Streak 7', '100 XP Club']);
  });

  it('does nothing for a student with no activity', async () => {
    studentData({});
    expect(await evaluateStudentBadges('s1')).toBe(0);
    expect(p.badge.findMany).not.toHaveBeenCalled();
    expect(p.studentBadge.createMany).not.toHaveBeenCalled();
  });

  it('awards nothing when every earned badge is deactivated', async () => {
    studentData({ attended: 1 });
    p.badge.findMany.mockResolvedValue([]);
    expect(await evaluateStudentBadges('s1')).toBe(0);
    expect(p.studentBadge.createMany).not.toHaveBeenCalled();
  });

  it('never throws when the database fails', async () => {
    p.studentProfile.findUnique.mockRejectedValue(new Error('db down'));
    await expect(evaluateStudentBadges('s1')).resolves.toBe(0);
  });
});

describe('evaluateTutorBadges', () => {
  it('awards TUTOR badges from taught classes, group classes, materials and recordings', async () => {
    p.scheduledSession.count.mockResolvedValueOnce(10).mockResolvedValueOnce(2);
    p.libraryMaterial.count.mockResolvedValue(5);
    p.recording.count.mockResolvedValue(3);
    p.tutorBadge.createMany.mockResolvedValue({ count: 4 });

    const count = await evaluateTutorBadges('t1');

    expect(count).toBe(4);
    const where = p.badge.findMany.mock.calls[0][0].where;
    expect(where.category).toBe('TUTOR');
    expect(where.name.in).toEqual([
      'First Class Taught',
      'Experienced Tutor',
      'Group Leader',
      'Resource Sharer',
    ]);
  });
});

describe('evaluateBadgesForCohort', () => {
  it('evaluates the tutor and each student, and ignores a missing cohort', async () => {
    p.cohort.findUnique.mockResolvedValueOnce(null);
    await expect(evaluateBadgesForCohort('missing')).resolves.toBeUndefined();

    p.cohort.findUnique.mockResolvedValue({
      tutorId: 't1',
      memberships: [{ studentId: 's1' }, { studentId: 's2' }],
    });
    p.scheduledSession.count.mockResolvedValue(0);
    p.libraryMaterial.count.mockResolvedValue(0);
    p.recording.count.mockResolvedValue(0);
    studentData({});
    await evaluateBadgesForCohort('c1');
    expect(p.studentProfile.findUnique).toHaveBeenCalledTimes(2);
  });
});
