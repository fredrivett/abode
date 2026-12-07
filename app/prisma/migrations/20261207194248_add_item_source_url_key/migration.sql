-- AlterTable
ALTER TABLE "items" ADD COLUMN     "source_url_key" TEXT;

-- CreateIndex
CREATE INDEX "items_user_id_source_url_key_idx" ON "items"("user_id", "source_url_key");
