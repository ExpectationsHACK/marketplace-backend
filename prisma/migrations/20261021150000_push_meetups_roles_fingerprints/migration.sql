-- CreateEnum
CREATE TYPE "MeetupStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'DECLINED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "ModerationActionType" ADD VALUE 'CHANGE_ROLE';

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'SOLD_TO_YOU';

-- AlterTable
ALTER TABLE "Listing" ADD COLUMN     "soldAt" TIMESTAMP(3),
ADD COLUMN     "soldToId" TEXT;

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "meetupAt" TIMESTAMP(3),
ADD COLUMN     "meetupPlace" TEXT,
ADD COLUMN     "meetupStatus" "MeetupStatus";

-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "verifiedPurchase" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "locale" TEXT NOT NULL DEFAULT 'en';

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PhotoFingerprint" (
    "path" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "uploaderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhotoFingerprint_pkey" PRIMARY KEY ("path")
);

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

-- CreateIndex
CREATE INDEX "PushSubscription_sessionId_idx" ON "PushSubscription"("sessionId");

-- CreateIndex
CREATE INDEX "PhotoFingerprint_hash_idx" ON "PhotoFingerprint"("hash");

-- CreateIndex
CREATE INDEX "Listing_soldToId_idx" ON "Listing"("soldToId");

-- AddForeignKey
ALTER TABLE "Listing" ADD CONSTRAINT "Listing_soldToId_fkey" FOREIGN KEY ("soldToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

