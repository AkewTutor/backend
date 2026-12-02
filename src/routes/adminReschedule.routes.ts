import { Router } from 'express';
import { listPending, review } from '../controllers/adminReschedule.controller.js';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';
import validateRequest from '../middlewares/validate.middleware.js';
import { reviewRescheduleSchema } from '../schemas/adminReschedule.schema.js';

export const adminRescheduleRouter = Router();

adminRescheduleRouter.use(authMiddleware, requireRole('ADMIN'));
adminRescheduleRouter.get('/', listPending);
adminRescheduleRouter.patch('/:requestId', validateRequest(reviewRescheduleSchema), review);
