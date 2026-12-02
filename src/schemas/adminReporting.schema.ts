import { z } from 'zod';

const pagination = {
  page: z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number(value) <= 1_000_000)
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((value) => Number(value) <= 100)
    .optional(),
};

export const getActivitySchema = z.object({
  query: z.object({
    dateRange: z.enum(['7d', '30d', '90d', '1y', 'all']).optional(),
    eventType: z
      .enum(['BOOKING', 'PAYMENT', 'DISPUTE', 'TUTOR_VERIFICATION', 'REFUND', 'PAYOUT'])
      .optional(),
    ...pagination,
  }),
});

export const tutorPerformanceQuery = z.object({
  ...pagination,
  tutorId: z.string().uuid().optional(),
  sortBy: z.enum(['uniqueStudentsTaught', 'badgeCount', 'complaintCount']).optional(),
  verificationStatus: z.enum(['PENDING', 'VERIFIED', 'REJECTED']).optional(),
});
