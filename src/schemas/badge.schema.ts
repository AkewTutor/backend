import { z } from 'zod';

export const createBadgeSchema = z.object({
  body: z.object({
    name: z.string().min(1),
    description: z.string().min(1),
    category: z.enum(['STUDENT', 'TUTOR']),
    criteriaDescription: z.string().min(1),
    isActive: z.boolean().optional(),
  }),
});

export const updateBadgeSchema = z.object({
  // Badges are built in: an admin can only activate or deactivate them.
  body: z
    .object({
      isActive: z.boolean(),
    })
    .strict(),
});
