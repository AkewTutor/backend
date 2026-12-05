import { Request, Response, NextFunction } from 'express';
import { getNextPaymentDue } from '../services/paymentDue.service.js';

export async function getNextDue(req: Request, res: Response, next: NextFunction) {
  try {
    const user = (req as any).user as { id: string; role: string };
    const studentId = typeof req.query.studentId === 'string' ? req.query.studentId : undefined;
    const items = await getNextPaymentDue(user.id, user.role, studentId);
    res.status(200).json({ statusCode: 200, success: true, message: 'OK', data: { items } });
  } catch (error) {
    next(error);
  }
}
