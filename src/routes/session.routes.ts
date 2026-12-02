import { Router } from 'express';
import authMiddleware, { requireRole } from '../middlewares/auth.middleware.js';
import validate from '../middlewares/validate.middleware.js';
import { provideJitsiLinkSchema } from '../schemas/session.schema.js';
import {
  listMySessions,
  getSession,
  provideLink,
  completeSession,
} from '../controllers/session.controller.js';

import { joinSession } from '../controllers/attendance.controller.js';

import {
  submitTutorReport,
  submitStudentReport,
  disputeOutcome,
  getMyAttendance,
  listPendingAttendance,
} from '../controllers/attendanceReport.controller.js';
import {
  tutorReportSchema,
  studentReportSchema,
  disputeSchema,
} from '../schemas/attendance.schema.js';

const router = Router();

router.use(authMiddleware);

router.get('/', listMySessions);
router.get('/:sessionId', getSession);

router.post(
  '/:sessionId/link',
  requireRole('TUTOR'),
  validate(provideJitsiLinkSchema),
  provideLink,
);

router.post('/:sessionId/complete', requireRole('TUTOR'), completeSession);

router.post('/:sessionId/join', requireRole('STUDENT', 'PARENT', 'TUTOR'), joinSession);

router.get('/attendance/pending', requireRole('STUDENT', 'PARENT', 'TUTOR'), listPendingAttendance);
router.get('/:sessionId/attendance', requireRole('STUDENT', 'PARENT', 'TUTOR'), getMyAttendance);
router.post(
  '/:sessionId/attendance/tutor',
  requireRole('TUTOR'),
  validate(tutorReportSchema),
  submitTutorReport,
);
router.post(
  '/:sessionId/attendance/student',
  requireRole('STUDENT', 'PARENT'),
  validate(studentReportSchema),
  submitStudentReport,
);
router.post(
  '/:sessionId/attendance/dispute',
  requireRole('STUDENT', 'PARENT', 'TUTOR'),
  validate(disputeSchema),
  disputeOutcome,
);

export default router;
