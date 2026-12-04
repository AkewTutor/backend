/**
 * tests/routes/challenge.routes.test.ts
 *
 * Challenges are built in: admins can list them and activate/deactivate only.
 * OWASP: A01:2021 – Broken Access Control.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../../src/services/challenge.service.js', () => ({
  listActiveChallenges: vi.fn(),
  createChallenge: vi.fn(),
  getMyProgress: vi.fn(),
  adminListChallenges: vi.fn(),
  setChallengeActive: vi.fn(),
}));

vi.mock('../../src/utils/profileIds.js', () => ({
  resolveGamificationCallerId: vi.fn(async (user: { id: string }) => user.id),
}));

vi.mock('../../src/utils/jwt.js', () => ({
  signAccessToken: vi.fn(),
  verifyAccessToken: vi.fn((token: string) => {
    if (token === 'admin-token') return { id: 'admin-1', role: 'ADMIN' };
    if (token === 'tutor-token') return { id: 'tutor-1', role: 'TUTOR' };
    if (token === 'student-token') return { id: 'student-1', role: 'STUDENT' };
    throw new Error('invalid token');
  }),
}));

import * as challengeService from '../../src/services/challenge.service.js';
import app from '../../src/app.js';

describe('challenge.routes.ts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (challengeService.listActiveChallenges as any).mockResolvedValue([]);
    (challengeService.getMyProgress as any).mockResolvedValue({ progress: [] });
    (challengeService.adminListChallenges as any).mockResolvedValue({ challenges: [] });
    (challengeService.setChallengeActive as any).mockResolvedValue({ id: 'c1', isActive: false });
  });

  it('GET /gamification/challenges succeeds with a Student token', async () => {
    const res = await request(app)
      .get('/api/v1/gamification/challenges')
      .set('Authorization', 'Bearer student-token');
    expect(res.status).toBe(200);
  });

  it('GET /gamification/challenges/me succeeds with a Student token', async () => {
    const res = await request(app)
      .get('/api/v1/gamification/challenges/me')
      .set('Authorization', 'Bearer student-token');
    expect(res.status).toBe(200);
  });

  it('GET /admin/challenges requires Admin — 401 with no token, 403 with a Tutor token, 200 as Admin', async () => {
    const noToken = await request(app).get('/api/v1/admin/challenges');
    const tutor = await request(app)
      .get('/api/v1/admin/challenges')
      .set('Authorization', 'Bearer tutor-token');
    const admin = await request(app)
      .get('/api/v1/admin/challenges')
      .set('Authorization', 'Bearer admin-token');
    expect(noToken.status).toBe(401);
    expect(tutor.status).toBe(403);
    expect(admin.status).toBe(200);
  });

  it('PATCH /admin/challenges/:id accepts only { isActive } for an Admin', async () => {
    const ok = await request(app)
      .patch('/api/v1/admin/challenges/c1')
      .set('Authorization', 'Bearer admin-token')
      .send({ isActive: false });
    const extra = await request(app)
      .patch('/api/v1/admin/challenges/c1')
      .set('Authorization', 'Bearer admin-token')
      .send({ isActive: false, title: 'Renamed' });
    expect(ok.status).toBe(200);
    expect(challengeService.setChallengeActive).toHaveBeenCalledWith('c1', false);
    expect(extra.status).toBe(400);
  });

  it('PATCH /admin/challenges/:id requires Admin', async () => {
    const tutor = await request(app)
      .patch('/api/v1/admin/challenges/c1')
      .set('Authorization', 'Bearer tutor-token')
      .send({ isActive: false });
    expect(tutor.status).toBe(403);
  });

  it('POST /admin/challenges no longer exists (challenges are built in)', async () => {
    const res = await request(app)
      .post('/api/v1/admin/challenges')
      .set('Authorization', 'Bearer admin-token')
      .send({ title: 'x' });
    expect(res.status).toBe(404);
  });
});
