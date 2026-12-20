-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('UPLOADING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "ResultStatus" AS ENUM ('DRAFT', 'READY', 'PUBLISHED');

-- CreateTable
CREATE TABLE "EvaluationCandidate" (
    "applicationId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "dateOfBirth" DATE NOT NULL,

    CONSTRAINT "EvaluationCandidate_pkey" PRIMARY KEY ("applicationId")
);

-- CreateTable
CREATE TABLE "ScanBatch" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "expectedChunks" INTEGER NOT NULL,
    "status" "BatchStatus" NOT NULL DEFAULT 'UPLOADING',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ScanBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanChunk" (
    "batchId" TEXT NOT NULL,
    "chunkNumber" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,

    CONSTRAINT "ScanChunk_pkey" PRIMARY KEY ("batchId","chunkNumber")
);

-- CreateTable
CREATE TABLE "AnswerSheet" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "batchId" TEXT NOT NULL,
    "sourceSheetId" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "answers" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerKey" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "questions" JSONB NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Score" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "rawQuarterPoints" INTEGER NOT NULL,
    "correctCount" INTEGER NOT NULL,
    "wrongCount" INTEGER NOT NULL,
    "blankCount" INTEGER NOT NULL,
    "droppedCount" INTEGER NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Score_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResultRevision" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "ResultStatus" NOT NULL DEFAULT 'DRAFT',
    "keyVersions" JSONB NOT NULL,
    "statistics" JSONB NOT NULL,
    "reason" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResultRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResultEntry" (
    "revisionId" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "scoreId" TEXT NOT NULL,
    "normalizedHundredths" INTEGER NOT NULL,
    "meritRank" INTEGER NOT NULL,

    CONSTRAINT "ResultEntry_pkey" PRIMARY KEY ("revisionId","applicationId")
);

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "eventId" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventVersion" INTEGER NOT NULL DEFAULT 1,
    "aggregateId" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EvaluationCandidate_examId_shiftNumber_idx" ON "EvaluationCandidate"("examId", "shiftNumber");

-- CreateIndex
CREATE UNIQUE INDEX "EvaluationCandidate_candidateId_examId_key" ON "EvaluationCandidate"("candidateId", "examId");

-- CreateIndex
CREATE INDEX "ScanBatch_examId_status_idx" ON "ScanBatch"("examId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ScanBatch_examId_checksum_key" ON "ScanBatch"("examId", "checksum");

-- CreateIndex
CREATE UNIQUE INDEX "ScanChunk_objectKey_key" ON "ScanChunk"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheet_applicationId_key" ON "AnswerSheet"("applicationId");

-- CreateIndex
CREATE INDEX "AnswerSheet_examId_shiftNumber_idx" ON "AnswerSheet"("examId", "shiftNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheet_examId_sourceSheetId_key" ON "AnswerSheet"("examId", "sourceSheetId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKey_examId_shiftNumber_version_key" ON "AnswerKey"("examId", "shiftNumber", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Score_sheetId_keyId_key" ON "Score"("sheetId", "keyId");

-- CreateIndex
CREATE UNIQUE INDEX "ResultRevision_examId_version_key" ON "ResultRevision"("examId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ResultEntry_revisionId_meritRank_key" ON "ResultEntry"("revisionId", "meritRank");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_dedupeKey_key" ON "OutboxEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "OutboxEvent_publishedAt_nextAttemptAt_idx" ON "OutboxEvent"("publishedAt", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "ScanChunk" ADD CONSTRAINT "ScanChunk_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ScanBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerSheet" ADD CONSTRAINT "AnswerSheet_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "EvaluationCandidate"("applicationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerSheet" ADD CONSTRAINT "AnswerSheet_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ScanBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Score" ADD CONSTRAINT "Score_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "AnswerSheet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Score" ADD CONSTRAINT "Score_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "AnswerKey"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultEntry" ADD CONSTRAINT "ResultEntry_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ResultRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultEntry" ADD CONSTRAINT "ResultEntry_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "EvaluationCandidate"("applicationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultEntry" ADD CONSTRAINT "ResultEntry_scoreId_fkey" FOREIGN KEY ("scoreId") REFERENCES "Score"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
