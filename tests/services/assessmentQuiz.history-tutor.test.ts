import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: { assessmentAttempt: { findMany: vi.fn() } },
}));

import { prisma } from '../../src/config/db.js';
import {
  getAssessmentHistory,
  getAssessmentHistoryPage,
} from '../../src/services/assessmentQuiz.service.js';

const db = prisma as any;

function row(tutor: any) {
  return {
    id: 'a1',
    quizId: 'q1',
    score: 1,
    total: 2,
    submittedAt: new Date(),
    supersededAt: null,
    quiz: {
      cohortId: 'c1',
      title: null,
      weekStartDate: new Date(),
      deletedAt: null,
      cohort: { tutor },
    },
    cohortMembership: {
      studentId: 'stu-1',
      student: { user: { name: null, email: 's6@test.local' } },
    },
  };
}

describe('getAssessmentHistory tutor info', () => {
  beforeEach(() => vi.clearAllMocks());

  it('loads the cohort tutor user with each attempt', async () => {
    db.assessmentAttempt.findMany.mockResolvedValue([]);
    await getAssessmentHistory('admin-1', 'ADMIN', {});
    const include = db.assessmentAttempt.findMany.mock.calls[0][0].include;
    expect(include.quiz.include.cohort.include.tutor.include.user).toBe(true);
  });

  it('uses the tutor user name when set', async () => {
    db.assessmentAttempt.findMany.mockResolvedValue([
      row({ user: { name: 'Abel Tesfaye', email: 't3@test.local' } }),
    ]);
    const rows = await getAssessmentHistory('admin-1', 'ADMIN', {});
    expect(rows[0]).toMatchObject({ tutorName: 'Abel Tesfaye', tutorEmail: 't3@test.local' });
  });

  it('falls back to the tutor email when no name is set', async () => {
    db.assessmentAttempt.findMany.mockResolvedValue([
      row({ user: { name: null, email: 't3@test.local' } }),
    ]);
    const rows = await getAssessmentHistory('admin-1', 'ADMIN', {});
    expect(rows[0].tutorName).toBe('t3@test.local');
  });
});

describe('getAssessmentHistory search by tutor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('matches the student or the cohort tutor name and email', async () => {
    db.assessmentAttempt.findMany.mockResolvedValue([]);
    await getAssessmentHistory('admin-1', 'ADMIN', { q: 't3' });
    const where = db.assessmentAttempt.findMany.mock.calls[0][0].where;
    expect(where.OR).toHaveLength(2);
    expect(where.OR[1].quiz.cohort.tutor.user.OR).toEqual([
      { email: { contains: 't3', mode: 'insensitive' } },
      { name: { contains: 't3', mode: 'insensitive' } },
    ]);
  });

  it('adds no search filter when q is empty', async () => {
    db.assessmentAttempt.findMany.mockResolvedValue([]);
    await getAssessmentHistory('admin-1', 'ADMIN', {});
    expect(db.assessmentAttempt.findMany.mock.calls[0][0].where.OR).toBeUndefined();
  });
});

function person(id: string, email: string) {
  return { cohortMembership: { studentId: id, student: { user: { name: null, email } } } };
}
const three = () => [person('c', 'c@x.test'), person('a', 'a@x.test'), person('b', 'b@x.test')];

describe('getAssessmentHistoryPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pages students A-Z and loads only that page of students', async () => {
    db.assessmentAttempt.findMany.mockResolvedValueOnce(three()).mockResolvedValueOnce([]);
    const res = await getAssessmentHistoryPage('admin-1', 'ADMIN', { page: 1, pageSize: 2 });
    expect(res).toMatchObject({ page: 1, pageSize: 2, totalStudents: 3, history: [] });
    expect(db.assessmentAttempt.findMany.mock.calls[0][0].distinct).toEqual(['cohortMembershipId']);
    const second = db.assessmentAttempt.findMany.mock.calls[1][0].where;
    expect(second.AND[1].cohortMembership.studentId.in).toEqual(['a', 'b']);
    expect(db.assessmentAttempt.findMany.mock.calls[1][0].take).toBeUndefined();
  });

  it('returns the remaining students on page 2', async () => {
    db.assessmentAttempt.findMany.mockResolvedValueOnce(three()).mockResolvedValueOnce([]);
    await getAssessmentHistoryPage('admin-1', 'ADMIN', { page: 2, pageSize: 2 });
    const second = db.assessmentAttempt.findMany.mock.calls[1][0].where;
    expect(second.AND[1].cohortMembership.studentId.in).toEqual(['c']);
  });

  it('skips the second query when nobody has attempts and defaults to page 1 of 20', async () => {
    db.assessmentAttempt.findMany.mockResolvedValueOnce([]);
    const res = await getAssessmentHistoryPage('admin-1', 'ADMIN', {});
    expect(res).toEqual({ history: [], page: 1, pageSize: 20, totalStudents: 0 });
    expect(db.assessmentAttempt.findMany).toHaveBeenCalledTimes(1);
  });

  it('rejects TUTOR with 403', async () => {
    await expect(getAssessmentHistoryPage('t1', 'TUTOR', {})).rejects.toThrow('Not authorized');
  });
});
