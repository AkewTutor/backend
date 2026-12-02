import { Request, Response, NextFunction } from 'express';
import * as adminReportingService from '../services/adminReporting.service.js';
import ApiError from '../utils/ApiError.js';
import { tutorPerformanceQuery } from '../schemas/adminReporting.schema.js';

export const getStats = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await adminReportingService.aggregatePlatformHealth();
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};

export const getActivity = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { page, limit, dateRange, eventType } = req.query;

    const result = await adminReportingService.getActivityHistory(
      page as string,
      limit as string,
      dateRange as string,
      eventType as string | undefined,
    );
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};

export const getTutorPerformance = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const query = tutorPerformanceQuery.safeParse(req.query);
    if (!query.success) throw new ApiError(400, 'Invalid tutor performance filters');
    const { tutorId, page, limit, sortBy, verificationStatus } = query.data;

    const result = await adminReportingService.getTutorPerformanceHistory(
      tutorId,
      page,
      limit,
      sortBy,
      verificationStatus,
    );
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};
