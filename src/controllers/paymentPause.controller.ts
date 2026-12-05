import { Request, Response, NextFunction } from 'express';
import { pauseOverdueMemberships } from '../services/paymentPause.service.js';
import { prisma } from '../config/db.js';
import ApiError from '../utils/ApiError.js';
import { assertCanAccessMembership } from '../services/membershipAccess.service.js';

export const getPauseStatus = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cohortMembershipId = req.query.cohortMembershipId as string;
    if (!cohortMembershipId) {
      throw new ApiError(400, 'cohortMembershipId is required');
    }

    const caller = (req as any).user as { id: string; role: string };
    await assertCanAccessMembership(caller.id, caller.role, cohortMembershipId);

    const pause = await prisma.paymentPause.findFirst({
      where: { cohortMembershipId, endedAt: null },
      orderBy: { startedAt: 'desc' },
    });

    if (!pause) {
      return res
        .status(200)
        .json({ statusCode: 200, success: true, message: 'OK', data: { isPaused: false } });
    }

    const sessions = await prisma.scheduledSession.findMany({
      where: {
        cohort: { memberships: { some: { id: cohortMembershipId } } },
        scheduledStart: { gte: pause.startedAt },
      },
      orderBy: { scheduledStart: 'asc' },
    });

    return res.status(200).json({
      statusCode: 200,
      success: true,
      message: 'OK',
      data: {
        isPaused: true,
        reason: pause.reason,
        affectedSessions: sessions.map((s) => ({
          sessionId: s.id,
          status: s.status,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};

export const runOverdue = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await pauseOverdueMemberships();
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};
