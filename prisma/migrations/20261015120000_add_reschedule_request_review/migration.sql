-- CreateEnum
CREATE TYPE "RescheduleStatus" AS ENUM ('APPLIED', 'PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "RescheduleRequest" ADD COLUMN "status" "RescheduleStatus" NOT NULL DEFAULT 'APPLIED',
ADD COLUMN "reviewedById" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3);
