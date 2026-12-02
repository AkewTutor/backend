import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/db.js', () => ({
  prisma: { messageThread: { findMany: vi.fn(), count: vi.fn() } },
}));

import { prisma } from '../../src/config/db.js';
import { listThreadsForAdmin } from '../../src/services/adminMessaging.service.js';

const row = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  cohortId: 'c1',
  status: 'ACTIVE',
  createdAt: new Date('2026-01-01T10:00:00Z'),
  _count: { messages: 3 },
  cohort: {
    format: 'ONE_TO_THREE',
    subject: { name: 'Math' },
    tutor: { user: { name: 'Tutor T' } },
    memberships: [
      { status: 'ACTIVE', student: { user: { name: 'Sam' } } },
      { status: 'ACTIVE', student: { user: { name: null } } },
    ],
  },
  ...over,
});

describe('listThreadsForAdmin', () => {
  beforeEach(() => vi.clearAllMocks());

  it('flattens subject, tutor, student names and message count', async () => {
    (prisma.messageThread.findMany as any).mockResolvedValue([row()]);
    (prisma.messageThread.count as any).mockResolvedValue(1);

    const result = await listThreadsForAdmin(1, 20);

    expect(result.total).toBe(1);
    expect(result.threads[0]).toMatchObject({
      id: 't1',
      cohortId: 'c1',
      status: 'ACTIVE',
      messageCount: 3,
      subjectName: 'Math',
      tutorName: 'Tutor T',
      studentNames: ['Sam'],
    });
  });

  it('paginates with skip and take', async () => {
    (prisma.messageThread.findMany as any).mockResolvedValue([]);
    (prisma.messageThread.count as any).mockResolvedValue(0);

    const result = await listThreadsForAdmin(2, 20);

    expect(prisma.messageThread.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 20, take: 20 }),
    );
    expect(result).toMatchObject({ threads: [], page: 2, limit: 20, total: 0 });
  });

  it('missing cohort relations give null names and no students', async () => {
    (prisma.messageThread.findMany as any).mockResolvedValue([row({ cohort: null })]);
    (prisma.messageThread.count as any).mockResolvedValue(1);

    const result = await listThreadsForAdmin(1, 20);

    expect(result.threads[0].subjectName).toBeNull();
    expect(result.threads[0].tutorName).toBeNull();
    expect(result.threads[0].studentNames).toEqual([]);
  });
});
