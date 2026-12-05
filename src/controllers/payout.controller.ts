import { Request, Response, NextFunction } from 'express';
import * as payoutService from '../services/payout.service.js';
import ApiError from '../utils/ApiError.js';

export const adminList = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { tutorId, status, page, limit } = req.query;

    const filters: any = {};
    if (tutorId) filters.tutorId = tutorId as string;
    if (status) filters.status = status as string;
    if (page) filters.page = parseInt(page as string);
    if (limit) filters.limit = parseInt(limit as string);

    const result = await payoutService.listPayouts(filters);
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};

export const adminMarkPaid = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const adminId = (req as any).user?.id;
    if (!adminId) throw new ApiError(401, 'Unauthorized');

    const payoutId = req.params.payoutId as string;

    const result = await payoutService.markPaid(payoutId, adminId);
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: result });
  } catch (err) {
    next(err);
  }
};

export const adminGenerate = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { periodStart, periodEnd } = req.body ?? {};
    const s = new Date(periodStart);
    const e = new Date(periodEnd);
    if (!periodStart || !periodEnd || Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
      throw new ApiError(400, 'periodStart and periodEnd must be valid dates');
    }
    if (e <= s) throw new ApiError(400, 'periodEnd must be after periodStart');
    if (String(periodEnd).length === 10) e.setUTCHours(23, 59, 59, 999);

    const result = await payoutService.generateMonthlyPayouts(
      s.toISOString(),
      e.toISOString(),
      typeof req.body?.tutorId === 'string' ? req.body.tutorId : undefined,
    );
    return res
      .status(201)
      .json({ statusCode: 201, success: true, message: 'Payouts generated', data: result });
  } catch (err) {
    next(err);
  }
};

export const adminDue = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const filter = typeof req.query.filter === 'string' ? req.query.filter : undefined;
    const due = await payoutService.listDuePayouts(filter);
    return res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: { due } });
  } catch (err) {
    next(err);
  }
};
