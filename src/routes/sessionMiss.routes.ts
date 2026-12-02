import { Router } from 'express';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';
import { listMisses, reportMiss } from '../controllers/sessionMiss.controller.js';

import validate from '../middlewares/validate.middleware.js';
import {
  listAttendanceQueue,
  adminResolveAttendance,
} from '../controllers/attendanceReport.controller.js';
import { adminResolveSchema } from '../schemas/attendance.schema.js';

const router = Router();

router.use(authMiddleware);

router.get('/', requireRole('TUTOR', 'ADMIN'), listMisses);

router.post('/', requireRole('ADMIN'), reportMiss);

// #47: Admin queue of attendance conflicts, disputes and unresolved classes.
router.get('/queue', requireRole('ADMIN'), listAttendanceQueue);
router.post(
  '/queue/:sessionId/resolve',
  requireRole('ADMIN'),
  validate(adminResolveSchema),
  adminResolveAttendance,
);

export default router;
