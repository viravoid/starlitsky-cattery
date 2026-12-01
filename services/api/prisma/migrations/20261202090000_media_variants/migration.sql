CREATE TABLE "media_variants" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "media_id" TEXT NOT NULL,
  "source_checksum" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "object_key" TEXT NOT NULL,
  "bucket" TEXT NOT NULL,
  "mime_type" TEXT,
  "size_bytes" INTEGER,
  "width" INTEGER,
  "height" INTEGER,
  "checksum" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "error_code" TEXT,
  "processing_at" DATETIME,
  "processed_at" DATETIME,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL,
  CONSTRAINT "media_variants_media_id_fkey" FOREIGN KEY ("media_id") REFERENCES "media_assets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "media_variants_media_id_source_checksum_name_key" ON "media_variants"("media_id", "source_checksum", "name");
CREATE INDEX "media_variants_status_processing_at_idx" ON "media_variants"("status", "processing_at");
