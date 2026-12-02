// #47 attendance: pure decision rules. No database access, so every rule is unit-testable.
export const SHORT_CLASS_RATIO = 0.5;

export type TutorAnswer = 'HELD' | 'NOT_HELD' | 'TECHNICAL';
export type StudentAnswer = 'ATTENDED' | 'TUTOR_NO_SHOW' | 'MISSED';

export interface StudentInput {
  studentId: string;
  /** The student, or an active parent of the student, clicked Join inside the window. */
  joined: boolean;
  answer: StudentAnswer | null;
  /** The tutor's roll for this student. */
  roll: 'PRESENT' | 'ABSENT' | null;
}

export interface ResolveInput {
  hasLink: boolean;
  tutorAnswer: TutorAnswer | null;
  tutorJoined: boolean;
  durationMinutes: number | null;
  plannedMinutes: number;
  hasRecording: boolean;
  students: StudentInput[];
  /** The 24 h answer window after the class end has closed. */
  deadlinePassed: boolean;
}

export type Outcome =
  | { kind: 'WAIT' }
  | {
      kind: 'RESOLVED';
      classStatus: 'COMPLETED' | 'MISSED';
      fault: 'TUTOR' | 'STUDENT' | 'NONE';
      resolution: string;
      absentStudentIds: string[];
    }
  | { kind: 'REVIEW'; reasons: string[] }
  | { kind: 'UNRESOLVED'; resolution: string };

const resolved = (
  classStatus: 'COMPLETED' | 'MISSED',
  fault: 'TUTOR' | 'STUDENT' | 'NONE',
  resolution: string,
  absentStudentIds: string[] = [],
): Outcome => ({ kind: 'RESOLVED', classStatus, fault, resolution, absentStudentIds });

type Verdict = 'PRESENT' | 'ABSENT' | 'WAIT' | { review: string };

/** Per-student verdict when the class was held (tutor said so, or a recording exists). */
function verdictHeld(s: StudentInput, deadlinePassed: boolean): Verdict {
  // A student admitting a miss is accepted: it is against their own interest.
  if (s.answer === 'MISSED') return 'ABSENT';

  const roll = s.roll ?? (s.joined ? 'PRESENT' : null);
  if (roll === 'PRESENT') {
    if (s.answer === 'TUTOR_NO_SHOW') return { review: 'TUTOR_HELD_BUT_STUDENT_SAYS_NO_SHOW' };
    return 'PRESENT';
  }
  if (roll === 'ABSENT') {
    if (s.answer === 'ATTENDED') return { review: 'ROLL_ABSENT_BUT_STUDENT_ATTENDED' };
    if (s.joined) {
      if (s.answer === null && !deadlinePassed) return 'WAIT';
      return { review: 'ROLL_ABSENT_BUT_STUDENT_JOINED' };
    }
    return 'ABSENT';
  }
  // No roll entry and no Join click.
  if (s.answer === 'ATTENDED') return { review: 'ATTENDED_WITHOUT_JOIN' };
  if (s.answer === null && !deadlinePassed) return 'WAIT';
  return 'ABSENT';
}

function resolveHeld(i: ResolveInput): Outcome {
  if (
    i.tutorAnswer === 'HELD' &&
    i.durationMinutes !== null &&
    i.plannedMinutes > 0 &&
    i.durationMinutes < i.plannedMinutes * SHORT_CLASS_RATIO
  ) {
    return { kind: 'REVIEW', reasons: ['SHORT_CLASS'] };
  }
  if (i.students.length === 0) return { kind: 'REVIEW', reasons: ['NO_MEMBERS'] };

  const verdicts = i.students.map((s) => ({ s, v: verdictHeld(s, i.deadlinePassed) }));
  const reasons = [
    ...new Set(verdicts.flatMap(({ v }) => (typeof v === 'object' ? [v.review] : []))),
  ];
  if (reasons.length) return { kind: 'REVIEW', reasons };
  if (verdicts.some(({ v }) => v === 'WAIT')) return { kind: 'WAIT' };

  const absent = verdicts.filter(({ v }) => v === 'ABSENT').map(({ s }) => s.studentId);
  const anyPresent = verdicts.some(({ v }) => v === 'PRESENT');
  if (anyPresent || i.hasRecording) return resolved('COMPLETED', 'NONE', 'HELD_CONFIRMED', absent);
  return resolved('COMPLETED', 'STUDENT', 'ALL_STUDENTS_ABSENT', absent);
}

/** Deadline passed, the tutor never answered, no recording. Silence alone never decides. */
function resolveSilentTutor(i: ResolveInput): Outcome {
  const joinedStudents = i.students.filter((s) => s.joined);
  const attended = i.students.filter((s) => s.answer === 'ATTENDED' && s.joined);
  const noShow = i.students.filter((s) => s.answer === 'TUTOR_NO_SHOW' && s.joined);
  const allIds = i.students.map((s) => s.studentId);

  if (noShow.length && !i.tutorJoined) {
    return resolved('MISSED', 'TUTOR', 'TUTOR_SILENT_STUDENT_WAITED');
  }
  if (attended.length && i.tutorJoined) {
    const absent = i.students.filter((s) => !s.joined).map((s) => s.studentId);
    return resolved('COMPLETED', 'NONE', 'STUDENT_CONFIRMED', absent);
  }
  if (noShow.length && i.tutorJoined) {
    return { kind: 'REVIEW', reasons: ['TUTOR_JOINED_BUT_STUDENT_SAYS_NO_SHOW'] };
  }
  if (attended.length && !i.tutorJoined) {
    return { kind: 'REVIEW', reasons: ['STUDENT_ATTENDED_TUTOR_NEVER_JOINED'] };
  }
  if (i.tutorJoined && joinedStudents.length === 0) {
    return resolved('COMPLETED', 'STUDENT', 'ONLY_TUTOR_JOINED', allIds);
  }
  if (!i.tutorJoined && joinedStudents.length > 0) {
    return resolved('MISSED', 'TUTOR', 'ONLY_STUDENTS_JOINED');
  }
  return { kind: 'UNRESOLVED', resolution: 'NOBODY_ANSWERED' };
}

export function resolveAttendance(i: ResolveInput): Outcome {
  // No link submitted by the end of the class: the tutor never held it. No answers needed.
  if (!i.hasLink) return resolved('MISSED', 'TUTOR', 'NO_LINK');

  // FR-MK-001: a technical failure on the tutor's side is a tutor-caused miss.
  if (i.tutorAnswer === 'TECHNICAL') return resolved('MISSED', 'TUTOR', 'TECHNICAL');
  if (i.tutorAnswer === 'NOT_HELD') {
    if (i.students.some((s) => s.answer === 'ATTENDED' && s.joined)) {
      return { kind: 'REVIEW', reasons: ['TUTOR_NOT_HELD_BUT_STUDENT_ATTENDED'] };
    }
    return resolved('MISSED', 'TUTOR', 'TUTOR_ADMITTED');
  }
  if (i.tutorAnswer === 'HELD' || i.hasRecording) return resolveHeld(i);

  if (!i.deadlinePassed) return { kind: 'WAIT' };
  return resolveSilentTutor(i);
}
