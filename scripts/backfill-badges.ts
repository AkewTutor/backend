import { prisma } from '../src/config/db.js';
import { backfillAllBadges, ensureBadgeCatalog } from '../src/services/badgeEngine.js';

async function main() {
  await ensureBadgeCatalog();
  const result = await backfillAllBadges();
  console.log('Badge backfill done:', JSON.stringify(result));
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
