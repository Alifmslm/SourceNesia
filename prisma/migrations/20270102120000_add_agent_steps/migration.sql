-- CreateEnum
CREATE TYPE "AgentRunStatus" AS ENUM ('RUNNING', 'WAITING_INPUT', 'WAITING_APPROVAL', 'COMPLETED', 'DECLINED', 'FAILED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AgentApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'DECLINED');

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN     "lockedUntil" TIMESTAMP(3),
ADD COLUMN     "status" "AgentRunStatus" NOT NULL DEFAULT 'RUNNING',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "AgentStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "tool" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "input" JSONB NOT NULL,
    "output" JSONB,
    "error" TEXT,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentApproval" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" "AgentApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "AgentApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentStep_runId_seq_key" ON "AgentStep"("runId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "AgentApproval_runId_key" ON "AgentApproval"("runId");

-- AddForeignKey
ALTER TABLE "AgentStep" ADD CONSTRAINT "AgentStep_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentApproval" ADD CONSTRAINT "AgentApproval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Existing runs: derive the status, and give open proposals an approval row so they can still be sent.
UPDATE "AgentRun" SET "status" = (CASE
  WHEN "proposal"->>'version' IS DISTINCT FROM '1' THEN 'REJECTED'
  WHEN EXISTS (SELECT 1 FROM "Rfq" r WHERE r."id" = "approvedRfqId" AND r."status" <> 'DRAFT') THEN 'COMPLETED'
  WHEN "approvedRfqId" IS NULL AND (
    "proposal"->'brief'->>'quantity' IS NULL OR "proposal"->'brief'->>'unit' IS NULL OR "proposal"->'brief'->>'destinationCountry' IS NULL
    OR ("proposal"->'brief'->>'deliveryDate' IS NULL AND "proposal"->>'deliveryFlexible' IS DISTINCT FROM 'true')
  ) THEN 'WAITING_INPUT'
  ELSE 'WAITING_APPROVAL' END)::"AgentRunStatus";

INSERT INTO "AgentApproval" ("id", "runId", "action", "status", "decidedAt")
SELECT gen_random_uuid()::text, "id", 'send_rfq',
  (CASE WHEN "status" = 'COMPLETED' THEN 'APPROVED' ELSE 'PENDING' END)::"AgentApprovalStatus",
  CASE WHEN "status" = 'COMPLETED' THEN "createdAt" END
FROM "AgentRun" WHERE "status" IN ('COMPLETED', 'WAITING_APPROVAL');
