import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    scheduledSession: { findUnique: vi.fn() },
    tutorProfile: { findUnique: vi.fn() },
    studentProfile: { findUnique: vi.fn() },
    parentProfile: { findUnique: vi.fn() },
    parentStudentRelationship: { findMany: vi.fn() },
    cohortMembership: { findFirst: vi.fn() },
    sessionJoin: { findFirst: vi.fn(), create: vi.fn() },
  },
}));
vi.mock('../../src/services/studentProfile.service.js', () => ({
  assertAccountStatusAllowsAccess: vi.fn(),
}));

import { prisma } from '../../src/config/db.js';
import { joinSession } from '../../src/services/attendance.service.js';

const p = prisma as any;
const NOW = new Date('2026-10-20T16:00:00Z');
const session = (over: any = {}) => ({
  id: 's1',
  cohortId: 'c1',
  status: 'SCHEDULED',
  jitsiLinkUrl: 'https://meet.jit.si/x',
  scheduledStart: new Date('2026-10-20T16:05:00Z'),
  scheduledEnd: new Date('2026-10-20T18:05:00Z'),
  cohort: { tutorId: 't1' },
  ...over,
});
const student = { id: 'u1', role: 'STUDENT' };

describe('joinSession (#47 step 2)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.clearAllMocks();
    p.studentProfile.findUnique.mockResolvedValue({ id: 'sp1' });
    p.cohortMembership.findFirst.mockResolvedValue({ id: 'm1' });
    p.sessionJoin.findFirst.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  it('logs the click and returns the link', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session());
    const r = await joinSession(student, 's1');
    expect(r.jitsiLinkUrl).toBe('https://meet.jit.si/x');
    expect(p.sessionJoin.create).toHaveBeenCalledTimes(1);
  });

  it('does not log a second click within 2 minutes', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session());
    p.sessionJoin.findFirst.mockResolvedValue({ id: 'j1' });
    await joinSession(student, 's1');
    expect(p.sessionJoin.create).not.toHaveBeenCalled();
  });

  it('rejects a student without a paid membership (403)', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session());
    p.cohortMembership.findFirst.mockResolvedValue(null);
    await expect(joinSession(student, 's1')).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects a tutor of another cohort (403)', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session());
    p.tutorProfile.findUnique.mockResolvedValue({ id: 'other' });
    await expect(joinSession({ id: 'u2', role: 'TUTOR' }, 's1')).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it('rejects when no link was submitted (409)', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session({ jitsiLinkUrl: null }));
    await expect(joinSession(student, 's1')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('rejects before the window opens and after the end (400)', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(
      session({ scheduledStart: new Date('2026-10-20T16:30:00Z') }),
    );
    await expect(joinSession(student, 's1')).rejects.toMatchObject({ statusCode: 400 });
    p.scheduledSession.findUnique.mockResolvedValue(
      session({ scheduledEnd: new Date('2026-10-20T15:59:00Z') }),
    );
    await expect(joinSession(student, 's1')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('rejects a class that is not SCHEDULED or RESCHEDULED (409)', async () => {
    p.scheduledSession.findUnique.mockResolvedValue(session({ status: 'MISSED' }));
    await expect(joinSession(student, 's1')).rejects.toMatchObject({ statusCode: 409 });
  });
});
