-- "Available as sample": only these products are sampled.
ALTER TABLE "Product" ADD COLUMN "sampleEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Nothing in use is switched off: every product that has ever had sample
-- stock, a territory sample shelf, or a sample issued to a doctor stays on.
UPDATE "Product" p SET "sampleEnabled" = true
WHERE EXISTS (SELECT 1 FROM "ProductBatch" b WHERE b."productId" = p.id AND b."stockClass" = 'free_sample')
   OR EXISTS (SELECT 1 FROM "TerritorySampleStock" t WHERE t."productId" = p.id)
   OR EXISTS (SELECT 1 FROM "Sample" s WHERE s."productId" = p.id);
