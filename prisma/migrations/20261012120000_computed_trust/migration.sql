-- Shop response rate is computed from real replies; null until there are enough.
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Storefront" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bio" TEXT NOT NULL DEFAULT '',
    "logoUrl" TEXT,
    "coverUrl" TEXT,
    "whatsappNumber" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "plan" TEXT NOT NULL DEFAULT 'FREE',
    "followersCount" INTEGER NOT NULL DEFAULT 0,
    "responseRate" INTEGER,
    "customDomain" TEXT,
    "domainStatus" TEXT NOT NULL DEFAULT 'NONE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Storefront_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Storefront" ("bio", "category", "city", "coverUrl", "createdAt", "customDomain", "domainStatus", "followersCount", "id", "isVerified", "logoUrl", "name", "ownerId", "plan", "responseRate", "slug", "updatedAt", "whatsappNumber") SELECT "bio", "category", "city", "coverUrl", "createdAt", "customDomain", "domainStatus", "followersCount", "id", "isVerified", "logoUrl", "name", "ownerId", "plan", "responseRate", "slug", "updatedAt", "whatsappNumber" FROM "Storefront";
DROP TABLE "Storefront";
ALTER TABLE "new_Storefront" RENAME TO "Storefront";
CREATE UNIQUE INDEX "Storefront_ownerId_key" ON "Storefront"("ownerId");
CREATE UNIQUE INDEX "Storefront_slug_key" ON "Storefront"("slug");
CREATE UNIQUE INDEX "Storefront_customDomain_key" ON "Storefront"("customDomain");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

