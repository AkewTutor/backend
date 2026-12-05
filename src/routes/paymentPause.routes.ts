import { Router } from 'express';
import { getPauseStatus, runOverdue } from '../controllers/paymentPause.controller.js';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';

const router = Router();

router.use(authMiddleware);

router.get('/status', getPauseStatus);
router.post('/run-overdue', requireRole('ADMIN'), runOverdue);

export default router;
