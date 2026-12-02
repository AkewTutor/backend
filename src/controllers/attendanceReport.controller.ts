import { Request, Response, NextFunction } from 'express';
import { SuccessResponse } from '../utils/ApiResponse.js';
import { HTTP_STATUS } from '../constants/index.js';
import * as svc from '../services/attendanceReport.service.js';

const wrap =
  (fn: (req: Request) => Promise<unknown>, status: number = HTTP_STATUS.OK) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await fn(req);
      res.status(status).json(new SuccessResponse(status, 'OK', result));
    } catch (error) {
      next(error);
    }
  };

const caller = (req: Request) => (req as any).user as { id: string; role: string };
const sid = (req: Request) => req.params.sessionId as string;

export const submitTutorReport = wrap((req) =>
  svc.submitTutorReport(caller(req), sid(req), req.body),
);
export const submitStudentReport = wrap((req) =>
  svc.submitStudentReport(caller(req), sid(req), req.body),
);
export const disputeOutcome = wrap((req) =>
  svc.disputeOutcome(caller(req), sid(req), req.body.reason),
);
export const getMyAttendance = wrap((req) => svc.getMyAttendance(caller(req), sid(req)));
export const listPendingAttendance = wrap((req) => svc.listPendingAttendance(caller(req)));
export const listAttendanceQueue = wrap((req) => svc.listAttendanceQueue(req.query));
export const adminResolveAttendance = wrap((req) =>
  svc.adminResolve(caller(req), sid(req), req.body),
);
