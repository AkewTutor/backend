import { describe, expect, it, vi } from 'vitest';

const { prisma, dispatchNotification } = vi.hoisted(() => ({
  prisma: {
    scheduledSession: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    sessionMiss: { deleteMany: vi.fn() },
    attendanceAuditLog: { create: vi.fn() },
    parentStudentRelationship: { findMany: vi.fn() },
  },
  dispatchNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../src/config/db.js', () => ({ prisma }));
vi.mock('../../src/services/notification.service.js', () => ({ dispatchNotification }));
vi.mock('../../src/services/sessionMiss.service.js', () => ({
  recordStudentCausedMiss: vi.fn(),
  recordTutorCausedMiss: vi.fn(),
}));

import { adminResolve } from '../../src/services/attendanceReport.service.js';

describe('adminResolve', () => {
  it('notifies the student, linked parent, and tutor when an admin decides the class was held', async () => {
    prisma.scheduledSession.findUnique.mockResolvedValue({
      id: 'original-class',
      scheduledStart: new Date('2026-10-15T04:53:00.000Z'),
      scheduledEnd: new Date('2026-10-15T06:53:00.000Z'),
      attendanceState: 'NEEDS_REVIEW',
      cohort: {
        tutor: { userId: 'tutor-user' },
        memberships: [{ studentId: 'student', student: { userId: 'student-user' } }],
      },
    });
    prisma.scheduledSession.findMany.mockResolvedValue([
      { id: 'makeup-class', status: 'SCHEDULED' },
    ]);
    prisma.scheduledSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.parentStudentRelationship.findMany.mockResolvedValue([
      { studentId: 'student', parent: { userId: 'parent-user' } },
    ]);

    await expect(
      adminResolve({ id: 'admin-user', role: 'ADMIN' }, 'original-class', {
        outcome: 'HELD',
        note: 'Reviewed the dispute.',
      }),
    ).resolves.toEqual({ state: 'RESOLVED', resolution: 'ADMIN_HELD' });

    expect(prisma.scheduledSession.update).toHaveBeenCalledWith({
      where: { id: 'makeup-class' },
      data: { status: 'CANCELLED' },
    });
    for (const userId of ['student-user', 'parent-user', 'tutor-user']) {
      const link = userId === 'tutor-user' ? '/tutor/conduct-class' : '/student/class-outcome';
      expect(dispatchNotification).toHaveBeenCalledWith(
        userId,
        'ATTENDANCE_REVIEW_RESOLVED',
        expect.objectContaining({
          body: expect.stringContaining('The class was held.'),
          link: link + '/original-class',
        }),
      );
    }
    expect(dispatchNotification).toHaveBeenCalledTimes(3);
  });
});
