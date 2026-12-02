import type { TutorVerificationStatus } from '@prisma/client';
import { prisma } from '../config/db.js';

export async function aggregatePlatformHealth() {
  const [
    openDisputes,
    overdueMatchApprovals,
    recordingComplianceEscalations,
    pendingPayoutBatches,
  ] = await Promise.all([
    prisma.complaintReport.count({ where: { status: 'OPEN' } }),
    prisma.cohort.count({
      where: { status: 'PENDING_ADMIN_APPROVAL', adminOverdueNotifiedAt: { not: null } },
    }),
    prisma.scheduledSession.count({ where: { recordingStatus: 'ESCALATED' } }),
    prisma.payout.count({ where: { status: 'PENDING' } }),
  ]);

  return {
    openDisputes,
    overdueMatchApprovals,
    recordingComplianceEscalations,
    pendingPayoutBatches,
    generatedAt: new Date(),
  };
}

const ACTIVITY_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };

export async function getActivityHistory(
  page: number | string = 1,
  limit: number | string = 20,
  dateRange: string = '30d',
  eventType?: string,
) {
  const parsedPage = Number(page);
  const parsedLimit = Number(limit);
  const offset = (parsedPage - 1) * parsedLimit;
  // Each source can contribute at most this many events to the merged prefix.
  const take = offset + parsedLimit;
  const days = ACTIVITY_DAYS[dateRange] ?? ACTIVITY_DAYS['30d'];
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const dateFilter = dateRange === 'all' ? {} : { gte: cutoff };
  const createdAt = { createdAt: dateFilter };
  const verifiedAt = { verifiedAt: { ...dateFilter, not: null } };
  const recentRows = {
    take,
    select: { id: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' as const }, { id: 'asc' as const }],
  };
  const sources = [
    {
      type: 'BOOKING',
      entity: 'Cohort',
      summary: 'Booking created',
      rows: () => prisma.cohort.findMany({ where: createdAt, ...recentRows }),
      count: () => prisma.cohort.count({ where: createdAt }),
    },
    {
      type: 'PAYMENT',
      entity: 'Payment',
      summary: 'Payment recorded',
      rows: () => prisma.payment.findMany({ where: createdAt, ...recentRows }),
      count: () => prisma.payment.count({ where: createdAt }),
    },
    {
      type: 'DISPUTE',
      entity: 'ComplaintReport',
      summary: 'Complaint filed',
      rows: () => prisma.complaintReport.findMany({ where: createdAt, ...recentRows }),
      count: () => prisma.complaintReport.count({ where: createdAt }),
    },
    {
      type: 'TUTOR_VERIFICATION',
      entity: 'TutorProfile',
      summary: 'Tutor verified',
      rows: async () =>
        (
          await prisma.tutorProfile.findMany({
            where: verifiedAt,
            take,
            select: { id: true, verifiedAt: true },
            orderBy: [{ verifiedAt: 'desc' }, { id: 'asc' }],
          })
        ).flatMap(({ id, verifiedAt }) => (verifiedAt ? [{ id, createdAt: verifiedAt }] : [])),
      count: () => prisma.tutorProfile.count({ where: verifiedAt }),
    },
    {
      type: 'REFUND',
      entity: 'Refund',
      summary: 'Refund recorded',
      rows: () => prisma.refund.findMany({ where: createdAt, ...recentRows }),
      count: () => prisma.refund.count({ where: createdAt }),
    },
    {
      type: 'PAYOUT',
      entity: 'Payout',
      summary: 'Payout created',
      rows: () => prisma.payout.findMany({ where: createdAt, ...recentRows }),
      count: () => prisma.payout.count({ where: createdAt }),
    },
  ];

  const results = await Promise.all(
    sources
      .filter((source) => !eventType || source.type === eventType)
      .map(async (source) => {
        const [rows, total] = await Promise.all([source.rows(), source.count()]);
        const events = rows.map((row) => ({
          id: `${source.type}:${row.id}`,
          eventType: source.type,
          summary: source.summary,
          relatedEntityType: source.entity,
          relatedEntityId: row.id,
          occurredAt: row.createdAt,
        }));
        return { events, total };
      }),
  );
  const events = results.flatMap((result) => result.events);
  events.sort(
    (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.id.localeCompare(b.id),
  );

  return {
    events: events.slice(offset, take),
    page: parsedPage,
    limit: parsedLimit,
    total: results.reduce((sum, result) => sum + result.total, 0),
  };
}

type TutorSort = 'uniqueStudentsTaught' | 'badgeCount' | 'complaintCount';

export async function getTutorPerformanceHistory(
  tutorId?: string,
  page: number | string = 1,
  limit: number | string = 20,
  sortField: TutorSort = 'uniqueStudentsTaught',
  verificationStatus: TutorVerificationStatus = 'VERIFIED',
) {
  const parsedPage = Number(page);
  const parsedLimit = Number(limit);
  const skip = (parsedPage - 1) * parsedLimit;
  const profiles = await prisma.tutorProfile.findMany({
    where: tutorId ? { id: tutorId } : { verificationStatus },
    select: {
      id: true,
      verificationStatus: true,
      createdAt: true,
      user: { select: { name: true, email: true } },
    },
  });

  const tutors = await Promise.all(
    profiles.map(async (profile) => {
      const tutorId = profile.id;
      const cohort = { tutorId };
      const [
        students,
        activeCohortCount,
        completedSessionCount,
        tutorCausedMissCount,
        badgeCount,
        complaintCount,
      ] = await Promise.all([
        prisma.cohortMembership.groupBy({ by: ['studentId'], where: { cohort } }),
        prisma.cohort.count({ where: { ...cohort, status: 'ACTIVE' } }),
        prisma.scheduledSession.count({ where: { cohort, status: 'COMPLETED' } }),
        prisma.sessionMiss.count({ where: { causedBy: 'TUTOR', session: { cohort } } }),
        prisma.tutorBadge.count({ where: { tutorId } }),
        prisma.complaintReport.count({
          where: { OR: [{ cohort }, { relatedCohortId: null, session: { cohort } }] },
        }),
      ]);

      return {
        tutorId,
        fullName: profile.user?.name?.trim() || profile.user?.email || 'Unnamed tutor',
        verificationStatus: profile.verificationStatus,
        uniqueStudentsTaught: students.length,
        activeCohortCount,
        completedSessionCount,
        tutorCausedMissCount,
        badgeCount,
        complaintCount,
        createdAt: profile.createdAt,
      };
    }),
  );

  tutors.sort(
    (a, b) =>
      b[sortField] - a[sortField] ||
      a.fullName.localeCompare(b.fullName) ||
      a.tutorId.localeCompare(b.tutorId),
  );
  return {
    tutors: tutors.slice(skip, skip + parsedLimit),
    page: parsedPage,
    limit: parsedLimit,
    total: tutors.length,
  };
}
