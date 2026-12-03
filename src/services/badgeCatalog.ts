import type { BadgeCategory } from '@prisma/client';

export type StudentMetric =
  | 'classesAttended'
  | 'quizzesSubmitted'
  | 'perfectQuizzes'
  | 'highScoreQuizzes'
  | 'longestStreak'
  | 'totalXP'
  | 'challengesCompleted';

export type TutorMetric =
  | 'sessionsTaught'
  | 'groupSessionsTaught'
  | 'materialsShared'
  | 'recordingsUploaded';

export interface BadgeDef<M extends string> {
  name: string;
  description: string;
  category: BadgeCategory;
  criteria: string;
  metric: M;
  threshold: number;
}

const s = (
  name: string,
  description: string,
  criteria: string,
  metric: StudentMetric,
  threshold: number,
): BadgeDef<StudentMetric> => ({
  name,
  description,
  category: 'STUDENT',
  criteria,
  metric,
  threshold,
});

const t = (
  name: string,
  description: string,
  criteria: string,
  metric: TutorMetric,
  threshold: number,
): BadgeDef<TutorMetric> => ({ name, description, category: 'TUTOR', criteria, metric, threshold });

// Built-in badges. Criteria are based on experience, performance or achievement, never on ratings.
export const STUDENT_BADGES: BadgeDef<StudentMetric>[] = [
  s('First Class', 'Attended your first class.', 'Attend 1 class.', 'classesAttended', 1),
  s('Regular Learner', 'Attended 10 classes.', 'Attend 10 classes.', 'classesAttended', 10),
  s('Dedicated Learner', 'Attended 25 classes.', 'Attend 25 classes.', 'classesAttended', 25),
  s('Class Champion', 'Attended 50 classes.', 'Attend 50 classes.', 'classesAttended', 50),
  s(
    'First Quiz',
    'Completed your first assessment.',
    'Submit 1 assessment.',
    'quizzesSubmitted',
    1,
  ),
  s('Quiz Regular', 'Completed 10 assessments.', 'Submit 10 assessments.', 'quizzesSubmitted', 10),
  s(
    'Perfect Score',
    'Got every question right on an assessment.',
    'Score 100% on 1 assessment.',
    'perfectQuizzes',
    1,
  ),
  s(
    'Sharp Mind',
    'Scored 80% or more on 5 assessments.',
    'Score 80% or more on 5 assessments.',
    'highScoreQuizzes',
    5,
  ),
  s(
    'Getting Started',
    'Kept a 3-day learning streak.',
    'Reach a 3-day streak.',
    'longestStreak',
    3,
  ),
  s('Streak 7', 'Kept a 7-day learning streak.', 'Reach a 7-day streak.', 'longestStreak', 7),
  s('Streak 30', 'Kept a 30-day learning streak.', 'Reach a 30-day streak.', 'longestStreak', 30),
  s('Streak 90', 'Kept a 90-day learning streak.', 'Reach a 90-day streak.', 'longestStreak', 90),
  s('100 XP Club', 'Earned 100 XP.', 'Reach 100 total XP.', 'totalXP', 100),
  s('500 XP Club', 'Earned 500 XP.', 'Reach 500 total XP.', 'totalXP', 500),
  s('1000 XP Club', 'Earned 1000 XP.', 'Reach 1000 total XP.', 'totalXP', 1000),
  s(
    'Challenge Rookie',
    'Completed your first challenge.',
    'Complete 1 challenge.',
    'challengesCompleted',
    1,
  ),
  s(
    'Challenge Champion',
    'Completed 5 challenges.',
    'Complete 5 challenges.',
    'challengesCompleted',
    5,
  ),
];

export const TUTOR_BADGES: BadgeDef<TutorMetric>[] = [
  t('First Class Taught', 'Taught your first class.', 'Teach 1 class.', 'sessionsTaught', 1),
  t('Experienced Tutor', 'Taught 10 classes.', 'Teach 10 classes.', 'sessionsTaught', 10),
  t('Veteran Tutor', 'Taught 50 classes.', 'Teach 50 classes.', 'sessionsTaught', 50),
  t('Century Tutor', 'Taught 100 classes.', 'Teach 100 classes.', 'sessionsTaught', 100),
  t('Group Leader', 'Taught a group class.', 'Teach 1 group class.', 'groupSessionsTaught', 1),
  t(
    'Resource Sharer',
    'Shared 5 library materials.',
    'Upload 5 library materials.',
    'materialsShared',
    5,
  ),
  t(
    'Library Builder',
    'Shared 20 library materials.',
    'Upload 20 library materials.',
    'materialsShared',
    20,
  ),
  t(
    'Class Recorder',
    'Uploaded 10 class recordings.',
    'Upload 10 recordings.',
    'recordingsUploaded',
    10,
  ),
];
