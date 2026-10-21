-- AlterTable
ALTER TABLE "OtpCode" ADD COLUMN "requestedById" TEXT;

-- CreateIndex
CREATE INDEX "OtpCode_requestedById_purpose_createdAt_idx" ON "OtpCode"("requestedById", "purpose", "createdAt");

