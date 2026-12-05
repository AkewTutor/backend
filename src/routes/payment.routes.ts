import { Router } from 'express';
import { initiate, preview, webhook, getHistory } from '../controllers/payment.controller.js';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { initiatePaymentSchema } from '../schemas/payment.schema.js';
import { getNextDue } from '../controllers/paymentDue.controller.js';
import { rateLimiter } from '../middlewares/rateLimiter.middleware.js';
import { PAYMENT_INITIATE_LIMIT } from '../config/rateLimits.js';

const initiateLimiter = rateLimiter(PAYMENT_INITIATE_LIMIT); // 10/hour, skipped in development
const requirePayerRole = requireRole('STUDENT', 'PARENT');

const router = Router();

router.post('/preview', authMiddleware, requirePayerRole, validate(initiatePaymentSchema), preview);
router.post(
  '/initiate',
  authMiddleware,
  requirePayerRole,
  initiateLimiter,
  validate(initiatePaymentSchema),
  initiate,
);
router.post('/webhook/chapa', webhook);
router.get('/history', authMiddleware, getHistory);
router.get('/next-due', authMiddleware, requirePayerRole, getNextDue);

export default router;
