import { z } from 'zod';

export const reviewRescheduleSchema = z.object({
  params: z.object({ requestId: z.string().uuid() }),
  body: z.object({ decision: z.enum(['APPROVE', 'REJECT']) }),
});
