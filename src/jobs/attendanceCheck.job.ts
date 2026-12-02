import { runAttendanceCycle } from '../services/attendanceReport.service.js';

/** Interval wrapper (docs 05a): all logic lives in attendanceReport.service.ts, so it is tested there. */
export const ATTENDANCE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export async function runAttendanceCheck() {
  try {
    return await runAttendanceCycle();
  } catch (error) {
    console.error('[attendanceCheck.job] scan failed', error);
    return null;
  }
}
