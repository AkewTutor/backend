import { prisma } from '../config/db.js';

/** True when the account has been suspended by an admin. */
export async function isAccountSuspended(userId: string): Promise<boolean> {
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: { status: true },
  });
  return account?.status === 'SUSPENDED';
}
