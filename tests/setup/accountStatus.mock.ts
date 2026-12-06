import { vi } from 'vitest';

// Unit and route tests mock Prisma without a user table, and none of them involve a suspended account.
vi.mock('../../src/utils/accountStatus.js', () => ({
  isAccountSuspended: vi.fn().mockResolvedValue(false),
}));
