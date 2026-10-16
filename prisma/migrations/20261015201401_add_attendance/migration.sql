-- CreateEnum
CREATE TYPE "AttendanceState" AS ENUM ('OPEN', 'RESOLVED', 'NEEDS_REVIEW', 'UNRESOLVED');

-- CreateEnum
CREATE TYPE "AttendanceAnswer" AS ENUM ('HELD', 'NOT_HELD', 'TECHNICAL', 'PRESENT', 'ABSENT', 'ATTENDED', 'TUTOR_NO_SHOW', 'MISSED');

-- AlterTable
ALTER TABLE "ScheduledSession" ADD COLUMN     "actualDurationMinutes" INTEGER,
ADD COLUMN     "attendanceDisputeReason" TEXT,
ADD COLUMN     "attendanceDisputedAt" TIMESTAMP(3),
ADD COLUMN     "attendanceDisputedById" TEXT,
ADD COLUMN     "attendancePromptedAt" TIMESTAMP(3),
ADD COLUMN     "attendanceRemindedAt" TIMESTAMP(3),
ADD COLUMN     "attendanceResolution" TEXT,
ADD COLUMN     "attendanceResolvedAt" TIMESTAMP(3),
ADD COLUMN     "attendanceResolvedBy" TEXT,
ADD COLUMN     "attendanceReviewReason" TEXT,
ADD COLUMN     "attendanceState" "AttendanceState" NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE "SessionJoin" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkUsed" TEXT NOT NULL,

    CONSTRAINT "SessionJoin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceReport" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "studentId" TEXT,
    "answer" "AttendanceAnswer" NOT NULL,
    "durationMinutes" INTEGER,
    "reason" TEXT,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceAuditLog" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttendanceAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SessionJoin_sessionId_userId_idx" ON "SessionJoin"("sessionId", "userId");

-- CreateIndex
CREATE INDEX "AttendanceReport_sessionId_idx" ON "AttendanceReport"("sessionId");

-- CreateIndex
CREATE INDEX "AttendanceReport_sessionId_reporterId_studentId_idx" ON "AttendanceReport"("sessionId", "reporterId", "studentId");

-- CreateIndex
CREATE INDEX "AttendanceAuditLog_sessionId_idx" ON "AttendanceAuditLog"("sessionId");

-- CreateIndex
CREATE INDEX "ScheduledSession_attendanceState_scheduledEnd_idx" ON "ScheduledSession"("attendanceState", "scheduledEnd");

-- AddForeignKey
ALTER TABLE "SessionJoin" ADD CONSTRAINT "SessionJoin_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ScheduledSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionJoin" ADD CONSTRAINT "SessionJoin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceReport" ADD CONSTRAINT "AttendanceReport_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ScheduledSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceReport" ADD CONSTRAINT "AttendanceReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceAuditLog" ADD CONSTRAINT "AttendanceAuditLog_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ScheduledSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
