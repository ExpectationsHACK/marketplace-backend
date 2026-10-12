-- CreateTable
CREATE TABLE "SmsDailyCount" (
    "day" TEXT NOT NULL PRIMARY KEY,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "alertedAt" DATETIME
);

