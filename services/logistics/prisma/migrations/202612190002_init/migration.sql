-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "AdmitCardStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "EligibleApplication" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "photoKey" TEXT,
    "districtPreferences" TEXT[],
    "requiresGroundFloor" BOOLEAN NOT NULL,
    "requiresScribe" BOOLEAN NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EligibleApplication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "eventId" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("eventId")
);

-- CreateTable
CREATE TABLE "Centre" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "district" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Centre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CentreShift" (
    "id" TEXT NOT NULL,
    "centreId" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CentreShift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Seat" (
    "id" TEXT NOT NULL,
    "centreShiftId" TEXT NOT NULL,
    "seatNumber" INTEGER NOT NULL,
    "groundFloor" BOOLEAN NOT NULL DEFAULT false,
    "scribeSupported" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Seat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Allocation" (
    "applicationId" TEXT NOT NULL,
    "seatId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Allocation_pkey" PRIMARY KEY ("applicationId")
);

-- CreateTable
CREATE TABLE "AllocationRun" (
    "id" TEXT NOT NULL,
    "examId" TEXT NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AllocationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdmitCard" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "AdmitCardStatus" NOT NULL DEFAULT 'PENDING',
    "objectKey" TEXT,
    "qrToken" TEXT NOT NULL,
    "readyAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdmitCard_pkey" PRIMARY KEY ("id")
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
CREATE INDEX "EligibleApplication_examId_submittedAt_idx" ON "EligibleApplication"("examId", "submittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "EligibleApplication_candidateId_examId_key" ON "EligibleApplication"("candidateId", "examId");

-- CreateIndex
CREATE UNIQUE INDEX "CentreShift_centreId_examId_shiftNumber_key" ON "CentreShift"("centreId", "examId", "shiftNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Seat_centreShiftId_seatNumber_key" ON "Seat"("centreShiftId", "seatNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Allocation_seatId_key" ON "Allocation"("seatId");

-- CreateIndex
CREATE INDEX "AllocationRun_examId_status_idx" ON "AllocationRun"("examId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_qrToken_key" ON "AdmitCard"("qrToken");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_applicationId_version_key" ON "AdmitCard"("applicationId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_dedupeKey_key" ON "OutboxEvent"("dedupeKey");

-- CreateIndex
CREATE INDEX "OutboxEvent_publishedAt_nextAttemptAt_idx" ON "OutboxEvent"("publishedAt", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "CentreShift" ADD CONSTRAINT "CentreShift_centreId_fkey" FOREIGN KEY ("centreId") REFERENCES "Centre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Seat" ADD CONSTRAINT "Seat_centreShiftId_fkey" FOREIGN KEY ("centreShiftId") REFERENCES "CentreShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Allocation" ADD CONSTRAINT "Allocation_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "EligibleApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Allocation" ADD CONSTRAINT "Allocation_seatId_fkey" FOREIGN KEY ("seatId") REFERENCES "Seat"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdmitCard" ADD CONSTRAINT "AdmitCard_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "EligibleApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
