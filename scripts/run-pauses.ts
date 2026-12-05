import { prisma } from '../src/config/db.js';
import { pauseOverdueMemberships } from '../src/services/paymentPause.service.js';

async function main() {
  const result = await pauseOverdueMemberships();
  console.log('Overdue pause run done:', JSON.stringify(result));
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
