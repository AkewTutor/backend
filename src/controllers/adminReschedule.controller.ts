import { Request, Response, NextFunction } from 'express';
import { SuccessResponse } from '../utils/ApiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';
import * as rescheduleService from '../services/reschedule.service.js';

export const listPending = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await rescheduleService.listPendingReschedules();
    res.status(HTTP_STATUS.OK).json(new SuccessResponse(HTTP_STATUS.OK, 'OK', result));
  } catch (error) {
    next(error);
  }
};

export const review = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id: adminId } = (req as any).user;
    const result = await rescheduleService.reviewReschedule(
      adminId,
      req.params.requestId as string,
      req.body.decision,
    );
    res.status(HTTP_STATUS.OK).json(new SuccessResponse(HTTP_STATUS.OK, 'OK', result));
  } catch (error) {
    next(error);
  }
};
