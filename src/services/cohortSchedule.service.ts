import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';

export const BILLING_CYCLE_WEEKS = 4;

const scheduleSchema = z.object({
  recurringSlots: z.array(
    z.object({
      startTime: z.string().datetime(),
      endTime: z.string().datetime(),
    }),
  ),
});

export function readCohortSchedule(schedule: Prisma.JsonValue) {
  const result = scheduleSchema.safeParse(schedule);
  return result.success
    ? result.data.recurringSlots.map(({ startTime, endTime }) => ({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
      }))
    : null;
}

export async function captureCohortSchedule(
  tutorId: string,
  sessionsPerWeek?: number | null,
  db: Pick<Prisma.TransactionClient, 'availabilitySlot'> = prisma,
) {
  const slots = await db.availabilitySlot.findMany({
    where: { tutorId, isRecurring: true },
    orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
    select: { startTime: true, endTime: true },
  });
  const distinct = new Map<string, (typeof slots)[number]>();
  for (const slot of slots) {
    const start = slot.startTime;
    const time = `${start.getUTCDay()}-${start.toISOString().slice(11)}`;
    if (!distinct.has(time)) distinct.set(time, slot);
  }
  const count = sessionsPerWeek ?? distinct.size;
  if (count <= 0 || count > distinct.size) {
    throw new ApiError(409, 'This class needs enough recurring availability before payment');
  }

  return {
    sessionsPerWeek: count,
    schedule: {
      recurringSlots: [...distinct.values()].slice(0, count).map(({ startTime, endTime }) => ({
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
      })),
    },
  };
}
