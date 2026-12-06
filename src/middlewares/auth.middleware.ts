import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types/index.js';
import { verifyAccessToken } from '../utils/jwt.js';
import ApiError from '../utils/ApiError.js';
import { HTTP_STATUS } from '../constants/index.js';
import { prisma } from '../config/db.js';

/**
 * Verifies the Bearer token and attaches { id, role } to req.user, taken
 * from the token payload; the account status is re-checked so a suspension applies at once. Any failure —
 * missing header, malformed header, expired/tampered/wrong-secret/
 * alg-confused token — surfaces as the identical ApiError(401) so callers
 * can't distinguish *why* auth failed.
 */
const authMiddleware = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next(new ApiError(HTTP_STATUS.UNAUTHORIZED, 'Missing, invalid, or expired token'));
    return;
  }

  const token = authHeader.slice('Bearer '.length);

  let payload: { id: string; role: string };
  try {
    payload = verifyAccessToken(token) as { id: string; role: string };
  } catch {
    next(new ApiError(HTTP_STATUS.UNAUTHORIZED, 'Missing, invalid, or expired token'));
    return;
  }

  try {
    // A suspension must apply on the next request, not when the token expires.
    const account = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { status: true },
    });
    if (account?.status === 'SUSPENDED') {
      next(new ApiError(HTTP_STATUS.UNAUTHORIZED, 'Account suspended'));
      return;
    }
  } catch (error) {
    next(error);
    return;
  }

  req.user = payload;
  next();
};

/**
 * Role-based access guard. Must run after authMiddleware. If req.user is
 * missing (authMiddleware never ran), fails gracefully with an ApiError
 * rather than throwing a TypeError.
 */
export const requireRole = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      next(new ApiError(HTTP_STATUS.UNAUTHORIZED, 'Authentication required'));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(new ApiError(HTTP_STATUS.FORBIDDEN, 'Insufficient permissions'));
      return;
    }

    next();
  };
};

export default authMiddleware;
