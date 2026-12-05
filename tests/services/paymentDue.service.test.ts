import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: {
    studentProfile: { findUnique: vi.fn() },
    parentProfile: { findUnique: vi.fn() },
    parentStudentRelationship: { findFirst: vi.fn() },
    cohortMembership: { findMany: vi.fn() },
    payment: { findFirst: vi.fn() },
    paymentPause: { findFirst: vi.fn() },
  },
}));

import { prisma } from '../../src/config/db.js';
import {
  dueStatus,
  getNextPaymentDue,
  isRenewalDue,
  renewalPeriodStart,
} from '../../src/services/paymentDue.service.js';

const DAY = 24 * 60 * 60 * 1000;
const db = prisma as any;

function setup(endInDays: number | null, paused = false) {
  db.studentProfile.findUnique.mockResolvedValue({ id: 'sp1' });
  db.cohortMembership.findMany.mockResolvedValue([{ id: 'm1', cohort: { format: 'ONE_TO_ONE' } }]);
  db.payment.findFirst.mockResolvedValue(
    endInDays === null ? null : { billingPeriodEnd: new Date(Date.now() + endInDays * DAY) },
  );
  db.paymentPause.findFirst.mockResolvedValue(paused ? { id: 'pause-1' } : null);
}

describe('dueStatus', () => {
  it('maps days left to a warning status', () => {
    expect(dueStatus(10, false)).toBe('OK');
    expect(dueStatus(3, false)).toBe('DUE_SOON');
    expect(dueStatus(1, false)).toBe('DUE_SOON');
    expect(dueStatus(0, false)).toBe('DUE_TODAY');
    expect(dueStatus(-1, false)).toBe('OVERDUE');
    expect(dueStatus(10, true)).toBe('PAUSED');
  });
});

describe('getNextPaymentDue', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the next payment date with no warning when far away', async () => {
    setup(10);
    const [item] = await getNextPaymentDue('u1', 'STUDENT');
    expect(item).toMatchObject({ cohortMembershipId: 'm1', daysLeft: 10, status: 'OK' });
  });

  it('warns 2 days before the period ends', async () => {
    setup(2);
    const [item] = await getNextPaymentDue('u1', 'STUDENT');
    expect(item).toMatchObject({ daysLeft: 2, status: 'DUE_SOON' });
  });

  it('flags an ended period as overdue and an open pause as paused', async () => {
    setup(-1);
    expect((await getNextPaymentDue('u1', 'STUDENT'))[0].status).toBe('OVERDUE');
    setup(-1, true);
    expect((await getNextPaymentDue('u1', 'STUDENT'))[0].status).toBe('PAUSED');
  });

  it('requires a studentId for a parent', async () => {
    await expect(getNextPaymentDue('u1', 'PARENT')).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('isRenewalDue', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is true when paused or within 3 days of the period end', async () => {
    setup(10, true);
    expect(await isRenewalDue('m1')).toBe(true);
    setup(3);
    expect(await isRenewalDue('m1')).toBe(true);
  });

  it('is false when the next payment is far away or there is no payment', async () => {
    setup(10);
    expect(await isRenewalDue('m1')).toBe(false);
    setup(null);
    expect(await isRenewalDue('m1')).toBe(false);
  });
});

describe('renewalPeriodStart', () => {
  beforeEach(() => vi.clearAllMocks());

  it('starts the new period where the current one ends when paying early', async () => {
    setup(2);
    const start = await renewalPeriodStart('m1');
    expect(start.getTime()).toBeGreaterThan(Date.now() + 1.9 * DAY);
  });

  it('starts now when the period already ended or there is no payment', async () => {
    setup(-1);
    expect(Math.abs((await renewalPeriodStart('m1')).getTime() - Date.now())).toBeLessThan(5000);
    setup(null);
    expect(Math.abs((await renewalPeriodStart('m1')).getTime() - Date.now())).toBeLessThan(5000);
  });
});
