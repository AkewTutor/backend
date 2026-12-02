/**
 * tests/services/session.service.test.ts
 *
 * Journey step 4.2. Spec: `09-4-class-delivery-library.md` §9.3.
 * FRs: FR-CD-001–003, FR-CD-006, FR-AC-008 (`assertSessionAccessAllowed` —
 * gap closed). Section 7 v3.2 cadence/billing.
 * OWASP: A01:2021 – Broken Access Control.
 *
 * Unit tier — Prisma mocked. `assertAccountStatusAllowsAccess` (accounts-
 * guardianship's studentProfile.service.ts) is mocked as a cross-feature call
 * per feature-decomposition.md §1.1 — no FK, so it's reached via a direct
 * service import, not a Prisma join.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    cohort: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    availabilitySlot: {
      findMany: vi.fn(),
    },
    cohortMembership: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    parentProfile: {
      findUnique: vi.fn(),
    },
    parentStudentRelationship: {
      findFirst: vi.fn(),
    },
    scheduledSession: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('../../src/services/studentProfile.service.js', () => ({
  assertAccountStatusAllowsAccess: vi.fn(),
}));

import { prisma } from '../../src/config/db.js';
import { assertAccountStatusAllowsAccess } from '../../src/services/studentProfile.service.js';
import {
  assertSessionAccessAllowed,
  generateSessionsForCohort,
  markCompleted,
  provideJitsiLink,
} from '../../src/services/session.service.js';
import ApiError from '../../src/utils/ApiError.js';

const COHORT_ID = 'cohort-1';
const TUTOR_ID = 'tutor-1';
const SESSION_ID = 'session-1';
const STUDENT_ID = 'student-1';
const PARENT_ID = 'parent-1';
const ADMIN_ID = 'admin-1';

function resetMocks() {
  vi.clearAllMocks();
  (assertAccountStatusAllowsAccess as any).mockResolvedValue(undefined);
}

describe('generateSessionsForCohort', () => {
  beforeEach(resetMocks);

  it('uses the confirmed slots instead of the tutor’s current availability', async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: 1,
      schedule: {
        recurringSlots: [
          { startTime: '2026-12-07T16:00:00.000Z', endTime: '2026-12-07T17:00:00.000Z' },
        ],
      },
    });
    vi.mocked(prisma.scheduledSession.findMany).mockResolvedValue([]);
    vi.mocked(prisma.scheduledSession.createMany).mockResolvedValue({ count: 4 });

    await expect(generateSessionsForCohort(COHORT_ID)).resolves.toEqual({ created: 4 });
    expect(prisma.availabilitySlot.findMany).not.toHaveBeenCalled();
    const rows = vi.mocked(prisma.scheduledSession.createMany).mock.calls[0]![0].data;
    expect(rows).toHaveLength(4);
  });

  it('sets Cohort.sessionsPerWeek from the count of distinct matched recurring AvailabilitySlots', async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: null,
      status: 'PENDING_PAYMENT',
    });
    (prisma.availabilitySlot.findMany as any).mockResolvedValue([
      { id: 'slot-1', tutorId: TUTOR_ID, isRecurring: true },
      { id: 'slot-2', tutorId: TUTOR_ID, isRecurring: true },
    ]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
    (prisma.cohort.update as any).mockResolvedValue({ id: COHORT_ID, sessionsPerWeek: 2 });
    (prisma.scheduledSession.createMany as any).mockResolvedValue({ count: 8 });

    await generateSessionsForCohort(COHORT_ID);

    const updateArg = (prisma.cohort.update as any).mock.calls[0][0];
    expect(updateArg.data.sessionsPerWeek).toBe(2);
  });

  it('generates sessionsPerWeek × 4 sessions for the cycle — 8 SCHEDULED rows for the authoritative worked example', async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: null,
      status: 'PENDING_PAYMENT',
    });
    (prisma.availabilitySlot.findMany as any).mockResolvedValue([
      {
        id: 'slot-1',
        tutorId: TUTOR_ID,
        isRecurring: true,
        startTime: new Date('2026-01-05T16:00:00Z'),
        endTime: new Date('2026-01-05T18:00:00Z'),
      },
      {
        id: 'slot-2',
        tutorId: TUTOR_ID,
        isRecurring: true,
        startTime: new Date('2026-01-07T16:00:00Z'),
        endTime: new Date('2026-01-07T18:00:00Z'),
      },
    ]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
    (prisma.cohort.update as any).mockResolvedValue({ id: COHORT_ID, sessionsPerWeek: 2 });
    (prisma.scheduledSession.createMany as any).mockResolvedValue({ count: 8 });

    await generateSessionsForCohort(COHORT_ID);

    const createManyArg = (prisma.scheduledSession.createMany as any).mock.calls[0][0];
    expect(createManyArg.data).toHaveLength(8);
    expect(createManyArg.data.every((row: any) => row.status === 'SCHEDULED')).toBe(true);
  });

  it('does not double-generate on a re-run for the same cycle — guarded by checking for existing sessions first', async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: 2,
      status: 'ACTIVE',
    });
    (prisma.availabilitySlot.findMany as any).mockResolvedValue([
      { id: 'slot-1', tutorId: TUTOR_ID, isRecurring: true },
      { id: 'slot-2', tutorId: TUTOR_ID, isRecurring: true },
    ]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => ({ id: `existing-${i}`, cohortId: COHORT_ID })),
    );

    await generateSessionsForCohort(COHORT_ID);

    expect(prisma.scheduledSession.createMany).not.toHaveBeenCalled();
  });

  it('does not overwrite an already-set sessionsPerWeek even if current availability would now compute differently', async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: 2,
      status: 'ACTIVE',
    });
    (prisma.availabilitySlot.findMany as any).mockResolvedValue([
      { id: 'slot-1', tutorId: TUTOR_ID, isRecurring: true },
      { id: 'slot-2', tutorId: TUTOR_ID, isRecurring: true },
      { id: 'slot-3', tutorId: TUTOR_ID, isRecurring: true },
    ]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
    (prisma.scheduledSession.createMany as any).mockResolvedValue({ count: 8 });

    await generateSessionsForCohort(COHORT_ID);

    const updateCalls = (prisma.cohort.update as any).mock.calls;
    const sessionsPerWeekChanged = updateCalls.some(
      (call: any[]) =>
        call[0]?.data?.sessionsPerWeek !== undefined && call[0].data.sessionsPerWeek !== 2,
    );
    expect(sessionsPerWeekChanged).toBe(false);
  });

  it("a tutor's later availability edits never affect an ACTIVE cohort's cadence", async () => {
    (prisma.cohort.findUnique as any).mockResolvedValue({
      id: COHORT_ID,
      tutorId: TUTOR_ID,
      sessionsPerWeek: 2,
      status: 'ACTIVE',
    });
    // Tutor has since removed/added slots — availability now computes to a different count.
    (prisma.availabilitySlot.findMany as any).mockResolvedValue([
      { id: 'slot-1', tutorId: TUTOR_ID, isRecurring: true },
    ]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
    (prisma.scheduledSession.createMany as any).mockResolvedValue({ count: 8 });

    await generateSessionsForCohort(COHORT_ID);

    const updateCalls = (prisma.cohort.update as any).mock.calls;
    const sessionsPerWeekChanged = updateCalls.some(
      (call: any[]) =>
        call[0]?.data?.sessionsPerWeek !== undefined && call[0].data.sessionsPerWeek !== 2,
    );
    expect(sessionsPerWeekChanged).toBe(false);
  });

  it('[#34] sessions are future-dated, 7 days apart and keep the same UTC time across a US DST change', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-14T09:00:00Z'));
    try {
      (prisma.cohort.findUnique as any).mockResolvedValue({
        id: COHORT_ID,
        tutorId: TUTOR_ID,
        sessionsPerWeek: null,
        status: 'PENDING_PAYMENT',
      });
      (prisma.availabilitySlot.findMany as any).mockResolvedValue([
        {
          id: 'slot-mon',
          tutorId: TUTOR_ID,
          isRecurring: true,
          startTime: new Date('2026-01-05T16:00:00Z'), // a Monday, 9 months back
          endTime: new Date('2026-01-05T18:00:00Z'),
        },
      ]);
      (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
      (prisma.cohort.update as any).mockResolvedValue({ id: COHORT_ID, sessionsPerWeek: 1 });
      (prisma.scheduledSession.createMany as any).mockResolvedValue({ count: 4 });

      await generateSessionsForCohort(COHORT_ID);

      const rows = (prisma.scheduledSession.createMany as any).mock.calls[0][0].data;
      expect(rows).toHaveLength(4);
      for (const r of rows) {
        expect(r.scheduledStart.getTime()).toBeGreaterThan(Date.now());
        expect(r.scheduledStart.getUTCDay()).toBe(1); // Monday
        expect(r.scheduledStart.getUTCHours()).toBe(16); // same UTC hour, across 2026-11-01 US DST end
        expect(r.scheduledEnd.getTime() - r.scheduledStart.getTime()).toBe(2 * 60 * 60 * 1000);
      }
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i].scheduledStart.getTime() - rows[i - 1].scheduledStart.getTime()).toBe(
          7 * 24 * 60 * 60 * 1000,
        );
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('provideJitsiLink', () => {
  const URL_ = 'https://meet.jit.si/abc';
  const mockSession = (over: Record<string, unknown>) =>
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      tutorId: TUTOR_ID,
      scheduledStart: new Date('2026-09-08T15:20:00Z'), // 20 min away
      scheduledEnd: new Date('2026-09-08T17:20:00Z'),
      jitsiLinkUrl: null,
      status: 'SCHEDULED',
      ...over,
    });

  beforeEach(() => {
    resetMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-08T15:00:00Z'));
    (prisma.scheduledSession.update as any).mockResolvedValue({
      id: SESSION_ID,
      jitsiLinkUrl: URL_,
      jitsiLinkSentAt: new Date(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves the link inside the 30-minute window with providedLateNotice: false', async () => {
    mockSession({});
    const result = await provideJitsiLink(TUTOR_ID, SESSION_ID, URL_);
    expect(result).toMatchObject({ id: SESSION_ID, jitsiLinkUrl: URL_, providedLateNotice: false });
  });

  it('accepts exactly 30 minutes before the start', async () => {
    mockSession({ scheduledStart: new Date('2026-09-08T15:30:00Z') });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).resolves.toBeTruthy();
  });

  it('rejects with 400 earlier than 30 minutes before the start', async () => {
    mockSession({ scheduledStart: new Date('2026-09-08T15:45:00Z') });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(prisma.scheduledSession.update).not.toHaveBeenCalled();
  });

  it('lets the tutor change an existing link before the class starts', async () => {
    mockSession({ jitsiLinkUrl: 'https://meet.jit.si/old' });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).resolves.toMatchObject({
      jitsiLinkUrl: URL_,
    });
  });

  it('rejects with 409 changing an existing link after the class has started', async () => {
    mockSession({
      scheduledStart: new Date('2026-09-08T14:50:00Z'),
      jitsiLinkUrl: 'https://meet.jit.si/old',
    });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('still allows a first link after the start with providedLateNotice: true', async () => {
    mockSession({ scheduledStart: new Date('2026-09-08T14:50:00Z') });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).resolves.toMatchObject({
      providedLateNotice: true,
    });
  });

  it('rejects with 400 once the class has ended or is not upcoming', async () => {
    mockSession({
      scheduledStart: new Date('2026-09-08T12:00:00Z'),
      scheduledEnd: new Date('2026-09-08T14:00:00Z'),
    });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).rejects.toMatchObject({
      statusCode: 400,
    });
    mockSession({ status: 'COMPLETED' });
    await expect(provideJitsiLink(TUTOR_ID, SESSION_ID, URL_)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('non-assigned tutor rejected (IDOR) with 403', async () => {
    mockSession({});
    await expect(provideJitsiLink('some-other-tutor', SESSION_ID, URL_)).rejects.toMatchObject({
      statusCode: 403,
      message: 'Not authorized to provide a link for this session',
    });
  });
});

describe('assertSessionAccessAllowed', () => {
  beforeEach(resetMocks);

  it('a Student caller with an ACTIVE account and a real membership resolves the ScheduledSession row', async () => {
    (assertAccountStatusAllowsAccess as any).mockResolvedValue(undefined);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });
    (prisma.cohortMembership.findFirst as any).mockResolvedValue({
      id: 'membership-1',
      cohortId: COHORT_ID,
      studentId: STUDENT_ID,
    });

    const result = await assertSessionAccessAllowed(STUDENT_ID, 'STUDENT', SESSION_ID);

    expect(result.id).toBe(SESSION_ID);
  });

  it('Student/Parent blocked on the guardian-hold — the same ApiError(403, ...) propagates unmodified, before the membership check', async () => {
    const holdError = new ApiError(403, 'Account access is on hold pending guardian action');
    (assertAccountStatusAllowsAccess as any).mockRejectedValue(holdError);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });

    await expect(
      assertSessionAccessAllowed(STUDENT_ID, 'STUDENT', SESSION_ID),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'Account access is on hold pending guardian action',
    });
    expect(prisma.cohortMembership.findFirst).not.toHaveBeenCalled();
  });

  it("a Parent caller is gated on the target student's status, not their own", async () => {
    const holdError = new ApiError(403, 'Account access is on hold pending guardian action');
    (assertAccountStatusAllowsAccess as any).mockRejectedValue(holdError);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });

    await expect(assertSessionAccessAllowed(PARENT_ID, 'PARENT', SESSION_ID)).rejects.toMatchObject(
      {
        statusCode: 403,
        message: 'Account access is on hold pending guardian action',
      },
    );
  });

  it('a Tutor caller is never gated by the guardian-hold check — assertAccountStatusAllowsAccess is asserted not called', async () => {
    (assertAccountStatusAllowsAccess as any).mockImplementation(() => {
      throw new Error('should not be called for a TUTOR caller');
    });
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });
    (prisma.cohort.findUnique as any).mockResolvedValue({ id: COHORT_ID, tutorId: TUTOR_ID });

    const result = await assertSessionAccessAllowed(TUTOR_ID, 'TUTOR', SESSION_ID);

    expect(result.id).toBe(SESSION_ID);
    expect(assertAccountStatusAllowsAccess).not.toHaveBeenCalled();
  });

  it('an Admin caller is never gated by the guardian-hold check', async () => {
    (assertAccountStatusAllowsAccess as any).mockImplementation(() => {
      throw new Error('should not be called for an ADMIN caller');
    });
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });

    const result = await assertSessionAccessAllowed(ADMIN_ID, 'ADMIN', SESSION_ID);

    expect(result.id).toBe(SESSION_ID);
    expect(assertAccountStatusAllowsAccess).not.toHaveBeenCalled();
  });

  it('caller with no relation to the cohort at all rejected (IDOR), independent of hold status', async () => {
    (assertAccountStatusAllowsAccess as any).mockResolvedValue(undefined);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });
    (prisma.cohortMembership.findFirst as any).mockResolvedValue(null);

    await expect(
      assertSessionAccessAllowed(STUDENT_ID, 'STUDENT', SESSION_ID),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'Not authorized to view this session',
    });
  });

  it('non-existent sessionId throws ApiError(404, ...)', async () => {
    (prisma.scheduledSession.findUnique as any).mockResolvedValue(null);

    await expect(
      assertSessionAccessAllowed(STUDENT_ID, 'STUDENT', 'a-uuid-that-does-not-exist'),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('markCompleted', () => {
  beforeEach(resetMocks);

  it('marks a SCHEDULED session completed', async () => {
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      tutorId: TUTOR_ID,
      status: 'SCHEDULED',
      jitsiLinkUrl: 'https://meet.jit.si/x',
      scheduledEnd: new Date(Date.now() - 60 * 60_000),
    });
    (prisma.scheduledSession.update as any).mockResolvedValue({
      id: SESSION_ID,
      status: 'COMPLETED',
    });

    const result = await markCompleted(TUTOR_ID, SESSION_ID);

    expect(result).toEqual({ id: SESSION_ID, status: 'COMPLETED' });
  });

  it('rejects completion before the class has ended with ApiError(400)', async () => {
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      tutorId: TUTOR_ID,
      status: 'SCHEDULED',
      jitsiLinkUrl: 'https://meet.jit.si/x',
      scheduledEnd: new Date(Date.now() + 60 * 60_000),
    });
    await expect(markCompleted(TUTOR_ID, SESSION_ID)).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.scheduledSession.update).not.toHaveBeenCalled();
  });

  it('rejects completion of an ended class that has no link with ApiError(400)', async () => {
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      tutorId: TUTOR_ID,
      status: 'SCHEDULED',
      jitsiLinkUrl: null,
      scheduledEnd: new Date(Date.now() - 60 * 60_000),
    });
    await expect(markCompleted(TUTOR_ID, SESSION_ID)).rejects.toMatchObject({ statusCode: 400 });
    expect(prisma.scheduledSession.update).not.toHaveBeenCalled();
  });

  it.each(['COMPLETED', 'MISSED', 'CANCELLED'])(
    'rejects an already-%s session with ApiError(409, "This session\'s status cannot be changed")',
    async (status) => {
      (prisma.scheduledSession.findUnique as any).mockResolvedValue({
        id: SESSION_ID,
        tutorId: TUTOR_ID,
        status,
      });

      await expect(markCompleted(TUTOR_ID, SESSION_ID)).rejects.toMatchObject({
        statusCode: 409,
        message: "This session's status cannot be changed",
      });
    },
  );
});

describe('listMySessions / getSession (co-located reads)', () => {
  beforeEach(resetMocks);

  it('no sessions yet resolves { sessions: [] }, not an error', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    const result = await listMySessions(STUDENT_ID, 'STUDENT');

    expect(result.sessions).toEqual([]);
  });

  it('getSession — non-member rejected (IDOR) with ApiError(403, "Not authorized to view this session")', async () => {
    (assertAccountStatusAllowsAccess as any).mockResolvedValue(undefined);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
    });
    (prisma.cohortMembership.findFirst as any).mockResolvedValue(null);

    const { getSession } = await import('../../src/services/session.service.js');

    await expect(getSession(STUDENT_ID, 'STUDENT', SESSION_ID)).rejects.toMatchObject({
      statusCode: 403,
      message: 'Not authorized to view this session',
    });
  });

  it('getSession reports PAYMENT_PAUSE_RESCHEDULED verbatim — this endpoint only reports it, never sets it', async () => {
    (assertAccountStatusAllowsAccess as any).mockResolvedValue(undefined);
    (prisma.scheduledSession.findUnique as any).mockResolvedValue({
      id: SESSION_ID,
      cohortId: COHORT_ID,
      status: 'PAYMENT_PAUSE_RESCHEDULED',
    });
    (prisma.cohortMembership.findFirst as any).mockResolvedValue({
      id: 'membership-1',
      cohortId: COHORT_ID,
      studentId: STUDENT_ID,
    });

    const { getSession } = await import('../../src/services/session.service.js');
    const result = await getSession(STUDENT_ID, 'STUDENT', SESSION_ID);

    expect(result.status).toBe('PAYMENT_PAUSE_RESCHEDULED');
  });

  it("listMySessions is scoped strictly to the caller's own cohorts — the query filter never returns another caller's sessions", async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([
      { id: SESSION_ID, cohortId: COHORT_ID },
    ]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    await listMySessions(STUDENT_ID, 'STUDENT');

    const findManyArg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(JSON.stringify(findManyArg)).toContain(COHORT_ID);
  });
});

describe('listMySessions — scoping, upcoming filter and shape', () => {
  beforeEach(resetMocks);

  const row = (over: Record<string, unknown> = {}) => ({
    id: SESSION_ID,
    cohortId: COHORT_ID,
    scheduledStart: new Date('2026-10-26T16:00:00Z'),
    scheduledEnd: new Date('2026-10-26T18:00:00Z'),
    status: 'SCHEDULED',
    cohort: {
      format: 'ONE_TO_THREE',
      subject: { name: 'Mathematics' },
      tutor: { user: { name: 'Hana' } },
      memberships: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }],
    },
    ...over,
  });

  async function list(role: string, id: string, options?: any) {
    const { listMySessions } = await import('../../src/services/session.service.js');
    return listMySessions(id, role, options);
  }

  it('student: only paid, not-ended memberships count, so unpaid or ended members see no sessions', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    await list('STUDENT', STUDENT_ID);

    const arg = (prisma.cohortMembership.findMany as any).mock.calls[0][0];
    expect(arg.where).toMatchObject({
      studentId: STUDENT_ID,
      billingCycleAnchorDate: { not: null },
      status: { not: 'ENDED' },
    });
  });

  it('student on hold gets the 403 from assertAccountStatusAllowsAccess, not an empty list', async () => {
    (assertAccountStatusAllowsAccess as any).mockRejectedValue(new ApiError(403, 'on hold'));
    await expect(list('STUDENT', STUDENT_ID)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('upcoming=true filters to sessions that have not ended, calendar statuses only, soonest first', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    await list('STUDENT', STUDENT_ID, { upcoming: 'true' });

    const arg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(arg.where.scheduledEnd.gte).toBeInstanceOf(Date);
    expect(arg.where.status).toEqual({
      in: ['SCHEDULED', 'RESCHEDULED', 'PAYMENT_PAUSE_RESCHEDULED'],
    });
    expect(arg.orderBy).toEqual({ scheduledStart: 'asc' });
  });

  it('without upcoming the status and end filters are absent (complaint picker keeps past sessions)', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    await list('STUDENT', STUDENT_ID);

    const arg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(arg.where.scheduledEnd).toBeUndefined();
    expect(arg.where.status).toBeUndefined();
  });

  it('returns subject, tutor, format and paid member count, and never other students', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([row()]);

    const result = await list('STUDENT', STUDENT_ID, { upcoming: 'true' });

    expect(result).toMatchObject({ page: 1, limit: 20, total: 1 });
    expect(result.sessions[0]).toMatchObject({
      id: SESSION_ID,
      subjectName: 'Mathematics',
      tutorName: 'Hana',
      format: 'ONE_TO_THREE',
      memberCount: 3,
    });
    expect(result.sessions[0]).not.toHaveProperty('cohort');
  });

  it('pages the result', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([
      row({ id: 'a' }),
      row({ id: 'b' }),
      row({ id: 'c' }),
    ]);

    const result = await list('STUDENT', STUDENT_ID, { page: '2', limit: '2' });

    expect(result.total).toBe(3);
    expect(result.sessions.map((s: any) => s.id)).toEqual(['c']);
  });

  it('tutor: scoped to their own cohorts', async () => {
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);
    await list('TUTOR', TUTOR_ID);
    const arg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(arg.where.cohort).toEqual({ tutorId: TUTOR_ID });
  });

  it('parent: studentId is required (400)', async () => {
    await expect(list('PARENT', 'parent-user')).rejects.toMatchObject({ statusCode: 400 });
  });

  it('parent: an unlinked or non-ACTIVE guardian link is refused (403)', async () => {
    (prisma.parentProfile.findUnique as any).mockResolvedValue({ id: PARENT_ID });
    (prisma.parentStudentRelationship.findFirst as any).mockResolvedValue(null);
    await expect(list('PARENT', 'parent-user', { studentId: STUDENT_ID })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("parent with an ACTIVE link sees the child's sessions", async () => {
    (prisma.parentProfile.findUnique as any).mockResolvedValue({ id: PARENT_ID });
    (prisma.parentStudentRelationship.findFirst as any).mockResolvedValue({ id: 'rel-1' });
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([row()]);

    const result = await list('PARENT', 'parent-user', { studentId: STUDENT_ID });

    expect(result.sessions).toHaveLength(1);
    expect(assertAccountStatusAllowsAccess).toHaveBeenCalledWith(STUDENT_ID);
  });
});

describe('listMySessions — scoping, upcoming filter and shape', () => {
  beforeEach(resetMocks);

  const row = (over: Record<string, unknown> = {}) => ({
    id: SESSION_ID,
    cohortId: COHORT_ID,
    scheduledStart: new Date('2026-10-26T16:00:00Z'),
    scheduledEnd: new Date('2026-10-26T18:00:00Z'),
    status: 'SCHEDULED',
    jitsiLinkUrl: null,
    cohort: {
      format: 'ONE_TO_THREE',
      subject: { name: 'Mathematics' },
      tutor: { user: { name: 'Tutor One' } },
      memberships: [{ id: 'm1' }, { id: 'm2' }],
    },
    ...over,
  });

  it('student sees only cohorts where their membership is ACTIVE (unpaid and ended are excluded)', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    await listMySessions(STUDENT_ID, 'STUDENT');

    expect(prisma.cohortMembership.findMany).toHaveBeenCalledWith({
      where: {
        studentId: STUDENT_ID,
        billingCycleAnchorDate: { not: null },
        status: { not: 'ENDED' },
      },
    });
    expect(assertAccountStatusAllowsAccess).toHaveBeenCalledWith(STUDENT_ID);
  });

  it('upcoming=true keeps open, not-yet-ended sessions and sorts soonest first', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    await listMySessions(STUDENT_ID, 'STUDENT', { upcoming: 'true' });

    const arg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(arg.orderBy).toEqual({ scheduledStart: 'asc' });
    expect(arg.where.scheduledEnd.gte).toBeInstanceOf(Date);
    expect(arg.where.status.in).toEqual(['SCHEDULED', 'RESCHEDULED', 'PAYMENT_PAUSE_RESCHEDULED']);
  });

  it('adds subject, tutor, format and a head count, and hides the raw cohort', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([row()]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    const result = await listMySessions(STUDENT_ID, 'STUDENT');

    expect(result.total).toBe(1);
    expect(result.sessions[0]).toMatchObject({
      subjectName: 'Mathematics',
      tutorName: 'Tutor One',
      format: 'ONE_TO_THREE',
      memberCount: 2,
    });
    expect(result.sessions[0]).not.toHaveProperty('cohort');
  });

  it('tutor is scoped to the cohorts they teach', async () => {
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    await listMySessions(TUTOR_ID, 'TUTOR');

    const arg = (prisma.scheduledSession.findMany as any).mock.calls[0][0];
    expect(arg.where.cohort).toEqual({ tutorId: TUTOR_ID });
    expect(prisma.cohortMembership.findMany).not.toHaveBeenCalled();
  });

  it('parent needs studentId (400) and an ACTIVE guardian relationship (403)', async () => {
    const { listMySessions } = await import('../../src/services/session.service.js');

    await expect(listMySessions(PARENT_ID, 'PARENT', {})).rejects.toMatchObject({
      statusCode: 400,
    });

    (prisma.parentProfile.findUnique as any).mockResolvedValue({ id: 'pp-1' });
    (prisma.parentStudentRelationship.findFirst as any).mockResolvedValue(null);
    await expect(
      listMySessions(PARENT_ID, 'PARENT', { studentId: STUDENT_ID }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('parent with an ACTIVE relationship sees the child’s cohorts', async () => {
    (prisma.parentProfile.findUnique as any).mockResolvedValue({ id: 'pp-1' });
    (prisma.parentStudentRelationship.findFirst as any).mockResolvedValue({ id: 'rel-1' });
    (prisma.cohortMembership.findMany as any).mockResolvedValue([{ cohortId: COHORT_ID }]);
    (prisma.scheduledSession.findMany as any).mockResolvedValue([]);

    const { listMySessions } = await import('../../src/services/session.service.js');
    await listMySessions(PARENT_ID, 'PARENT', { studentId: STUDENT_ID });

    expect(prisma.cohortMembership.findMany).toHaveBeenCalledWith({
      where: {
        studentId: STUDENT_ID,
        billingCycleAnchorDate: { not: null },
        status: { not: 'ENDED' },
      },
    });
  });

  it('rejects an unknown status filter with 400', async () => {
    (prisma.cohortMembership.findMany as any).mockResolvedValue([]);
    const { listMySessions } = await import('../../src/services/session.service.js');
    await expect(listMySessions(STUDENT_ID, 'STUDENT', { status: 'BOGUS' })).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});
