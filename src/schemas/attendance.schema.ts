import { z } from 'zod';

const reason = z.string().trim().min(3).max(500);

export const tutorReportSchema = z.object({
  body: z
    .object({
      answer: z.enum(['HELD', 'NOT_HELD', 'TECHNICAL']),
      durationMinutes: z.number().int().min(1).max(600).optional(),
      reason: reason.optional(),
      roll: z
        .array(z.object({ studentId: z.string().min(1), present: z.boolean() }))
        .max(10)
        .optional(),
    })
    .superRefine((b, ctx) => {
      if (b.answer === 'HELD' && b.durationMinutes === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['durationMinutes'],
          message: 'Enter how long the class lasted',
        });
      }
      if (b.answer !== 'HELD' && !b.reason) {
        ctx.addIssue({ code: 'custom', path: ['reason'], message: 'A short reason is required' });
      }
    }),
});

export const studentReportSchema = z.object({
  body: z.object({
    answer: z.enum(['ATTENDED', 'TUTOR_NO_SHOW', 'MISSED']),
    studentId: z.string().min(1).optional(),
  }),
});

export const disputeSchema = z.object({ body: z.object({ reason }) });

export const adminResolveSchema = z.object({
  body: z.object({
    outcome: z.enum(['HELD', 'TUTOR_MISS', 'STUDENT_MISS']),
    note: reason,
  }),
});
