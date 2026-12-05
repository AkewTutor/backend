import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    cohortMembership: { findMany: vi.fn() },
    payment: { findFirst: vi.fn() },
    paymentPause: { findFirst: vi.fn(), create: vi.fn() },
  },
}));

import { prisma } from '../../src/config/db.js';
import { pauseOverdueMemberships } from '../../src/services/paymentPause.service.js';

const DAY = 24 * 60 * 60 * 1000;
const db = prisma as any;

function setup(periodEnd: Date | null, openPause: boolean) {
  db.cohortMembership.findMany.mockResolvedValue([{ id: 'm1' }]);
  db.payment.findFirst.mockResolvedValue(periodEnd ? { billingPeriodEnd: periodEnd } : null);
  db.paymentPause.findFirst.mockResolvedValue(openPause ? { id: 'pause-1' } : null);
}

describe('pauseOverdueMemberships', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pauses a membership whose paid period has ended', async () => {
    setup(new Date(Date.now() - DAY), false);
    expect(await pauseOverdueMemberships()).toEqual({ paused: 1 });
    expect(db.paymentPause.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ cohortMembershipId: 'm1', reason: 'NONPAYMENT' }),
    });
  });

  it('leaves a paid-up membership alone', async () => {
    setup(new Date(Date.now() + DAY), false);
    expect(await pauseOverdueMemberships()).toEqual({ paused: 0 });
    expect(db.paymentPause.create).not.toHaveBeenCalled();
  });

  it('does not start a second pause when one is already open', async () => {
    setup(new Date(Date.now() - DAY), true);
    expect(await pauseOverdueMemberships()).toEqual({ paused: 0 });
    expect(db.paymentPause.create).not.toHaveBeenCalled();
  });

  it('skips a membership that has never paid successfully', async () => {
    setup(null, false);
    expect(await pauseOverdueMemberships()).toEqual({ paused: 0 });
    expect(db.paymentPause.create).not.toHaveBeenCalled();
  });
});
