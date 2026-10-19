-- DropIndex
DROP INDEX "Listing_category_status_createdAt_idx";

-- DropIndex
DROP INDEX "Listing_status_createdAt_idx";

-- CreateIndex
CREATE INDEX "Listing_status_createdAt_expiresAt_idx" ON "Listing"("status", "createdAt", "expiresAt");

-- CreateIndex
CREATE INDEX "Listing_category_status_createdAt_expiresAt_idx" ON "Listing"("category", "status", "createdAt", "expiresAt");


-- Fresh statistics, so the planner picks these indexes well from the start.
ANALYZE;
