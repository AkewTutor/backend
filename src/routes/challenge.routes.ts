import { Router } from 'express';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { updateChallengeSchema } from '../schemas/challenge.schema.js';
import {
  listActive,
  getMyProgress,
  adminList,
  adminToggle,
} from '../controllers/challenge.controller.js';

export const gamificationChallengeRouter = Router();
export const adminChallengeRouter = Router();

// /api/v1/gamification/challenges
gamificationChallengeRouter.use(authMiddleware);
gamificationChallengeRouter.get('/', requireRole('STUDENT', 'PARENT'), listActive);
gamificationChallengeRouter.get('/me', requireRole('STUDENT', 'PARENT'), getMyProgress);

// /api/v1/admin/challenges (built in: list and activate/deactivate only)
adminChallengeRouter.use(authMiddleware, requireRole('ADMIN'));
adminChallengeRouter.get('/', adminList);
adminChallengeRouter.patch('/:challengeId', validate(updateChallengeSchema), adminToggle);
