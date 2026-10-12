-- CreateTable
CREATE TABLE "ShopDailyStat" (
    "storefrontId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "whatsappTaps" INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY ("storefrontId", "day"),
    CONSTRAINT "ShopDailyStat_storefrontId_fkey" FOREIGN KEY ("storefrontId") REFERENCES "Storefront" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

