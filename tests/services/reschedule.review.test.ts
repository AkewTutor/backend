import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    scheduledSession: { findFirst: vi.fn(), update: vi.fn() },
    cohortMembership: { findMany: vi.fn() },
    rescheduleRequest: { findUnique: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));
vi.mock('../../src/services/sessionMiss.service.js', () => ({
  recordTutorCausedMiss: vi.fn(),
  recordStudentCausedMiss: vi.fn(),
}));

import { prisma } from '../../src/config/db.js';
import { reviewReschedule } from '../../src/services/reschedule.service.js';

const future = (h: number) => new Date(Date.now() + h * 3_600_000);

function pending(over: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    status: 'PENDING_REVIEW',
    requestedNewStart: future(48),
    session: {
      id: 's1',
      cohortId: 'cohort-1',
      cohort: { tutorId: 'tutor-1' },
      status: 'SCHEDULED',
      scheduledStart: future(24),
      scheduledEnd: future(26),
    },
    ...over,
  };
}

describe('reviewReschedule', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.cohortMembership.findMany).mockResolvedValue([]);
    vi.mocked(prisma.scheduledSession.findFirst).mockResolvedValue(null);
  });

  it('approve moves the session, keeps the class length and marks APPROVED', async () => {
    (prisma.rescheduleRequest.findUnique as any).mockResolvedValue(pending());
    (prisma.rescheduleRequest.update as any).mockResolvedValue({ status: 'APPROVED' });

    const result = await reviewReschedule('admin-1', 'r1', 'APPROVE');

    expect(result).toMatchObject({ status: 'APPROVED' });
    const data = (prisma.scheduledSession.update as any).mock.calls[0][0].data;
    expect(data.scheduledEnd.getTime() - data.scheduledStart.getTime()).toBe(2 * 3_600_000);
  });

  it('reject marks REJECTED and does not move the session', async () => {
    (prisma.rescheduleRequest.findUnique as any).mockResolvedValue(pending());
    (prisma.rescheduleRequest.update as any).mockResolvedValue({ status: 'REJECTED' });

    await reviewReschedule('admin-1', 'r1', 'REJECT');

    expect(prisma.scheduledSession.update).not.toHaveBeenCalled();
  });

  it('an already reviewed request returns 409', async () => {
    (prisma.rescheduleRequest.findUnique as any).mockResolvedValue(pending({ status: 'APPROVED' }));
    await expect(reviewReschedule('admin-1', 'r1', 'APPROVE')).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('approve fails with 400 when the requested time has passed', async () => {
    (prisma.rescheduleRequest.findUnique as any).mockResolvedValue(
      pending({ requestedNewStart: future(-1) }),
    );
    await expect(reviewReschedule('admin-1', 'r1', 'APPROVE')).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});
