-- Expand only: existing quantity, price and sample-pack meanings are unchanged.
CREATE TABLE "ProductUnitEntry" (
  "id" TEXT NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL,
  "kind" TEXT NOT NULL, "code" TEXT NOT NULL, "singular" TEXT NOT NULL, "plural" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductUnitEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ProductUnitEntry_kind_check" CHECK ("kind" IN ('count', 'form'))
);
CREATE UNIQUE INDEX "ProductUnitEntry_tenantId_kind_code_key" ON "ProductUnitEntry"("tenantId", "kind", "code");
CREATE INDEX "ProductUnitEntry_tenantId_idx" ON "ProductUnitEntry"("tenantId");
ALTER TABLE "Product"
  ADD COLUMN "quantityUnit" TEXT,
  ADD COLUMN "contentQuantity" DECIMAL(14,4),
  ADD COLUMN "contentUnit" TEXT,
  ADD COLUMN "productForm" TEXT,
  ADD COLUMN "packagingNote" TEXT,
  ADD COLUMN "unitVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD CONSTRAINT "Product_content_pair_check" CHECK (
  ("contentQuantity" IS NULL AND "contentUnit" IS NULL) OR
  ("quantityUnit" IS NOT NULL AND "contentQuantity" IS NOT NULL AND "contentQuantity" > 0 AND "contentUnit" IS NOT NULL)
);
-- Null means historical/legacy units. Never backfill from today's Product definition.
ALTER TABLE "OrderItem" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "SecondaryOrderItem" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "Sample" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "SamplePlan" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "Product" ADD COLUMN "quantityUnitSingular" TEXT, ADD COLUMN "quantityUnitPlural" TEXT;
-- Legacy samplePackSize arithmetic remains untouched, even after unit confirmation.
ALTER TABLE "Product" ADD COLUMN "wholePackSampling" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "InventoryBatchMovement" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "DoctorInventoryTxn" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "SampleAllocation" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "SampleStockTxn" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "ProductSalesTarget" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "ProductBatch" ADD COLUMN "unitSnapshot" JSONB;
ALTER TABLE "Product" ADD COLUMN "unitUsedAt" TIMESTAMP(3);

-- A first-use marker closes the race between an empty product being reconfigured
-- and its first order/stock/plan being written. It is written once, not on each
-- movement. No stock, prices, historical documents or quantity meanings change.
CREATE FUNCTION record_product_unit_use(p_tenant TEXT, p_product TEXT, p_snapshot JSONB)
RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE current_product "Product"%ROWTYPE;
BEGIN
  UPDATE "Product" SET "unitUsedAt" = CURRENT_TIMESTAMP
    WHERE "id" = p_product AND "tenantId" = p_tenant AND "unitUsedAt" IS NULL
    RETURNING * INTO current_product;
  IF NOT FOUND THEN
    SELECT * INTO current_product FROM "Product" WHERE "id" = p_product AND "tenantId" = p_tenant;
  END IF;
  IF current_product."id" IS NULL THEN
    RAISE EXCEPTION 'product_unit_scope: Product does not belong to this tenant'
      USING ERRCODE = '23514', CONSTRAINT = 'product_unit_scope';
  END IF;
  -- Null snapshots remain legacy evidence. Existing legacy reversal/revision
  -- copies must not acquire a later definition. Configured snapshots must match
  -- the physical presentation, even if prepared before this transaction began.
  IF p_snapshot->>'quantityUnit' IS NOT NULL AND (
    p_snapshot->>'quantityUnit' IS DISTINCT FROM current_product."quantityUnit" OR
    (p_snapshot->>'contentQuantity')::NUMERIC IS DISTINCT FROM current_product."contentQuantity" OR
    p_snapshot->>'contentUnit' IS DISTINCT FROM current_product."contentUnit"
  ) THEN
    RAISE EXCEPTION 'product_unit_version_conflict: Refresh the product and review the quantity'
      USING ERRCODE = '23514', CONSTRAINT = 'product_unit_version_conflict';
  END IF;
END;
$$;

CREATE FUNCTION record_product_unit_row_use() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE row_tenant TEXT;
BEGIN
  row_tenant := to_jsonb(NEW)->>'tenantId';
  IF TG_TABLE_NAME = 'OrderItem' THEN
    SELECT "tenantId" INTO row_tenant FROM "Order" WHERE "id" = NEW."orderId";
  ELSIF TG_TABLE_NAME = 'SecondaryOrderItem' THEN
    SELECT "tenantId" INTO row_tenant FROM "SecondaryOrder" WHERE "id" = NEW."orderId";
  END IF;
  PERFORM record_product_unit_use(row_tenant, NEW."productId", to_jsonb(NEW)->'unitSnapshot');
  RETURN NEW;
END;
$$;

DO $$
DECLARE target_table TEXT;
BEGIN
  FOREACH target_table IN ARRAY ARRAY[
    'OrderItem', 'SecondaryOrderItem', 'Sample', 'SamplePlan', 'ProductBatch',
    'DoctorInventoryTxn', 'DoctorInventoryBalance', 'StockistInventory', 'ChemistInventory',
    'ProductSalesTarget', 'SampleAllocation', 'TerritorySampleStock', 'SampleStockTxn',
    'InventoryBatchMovement'
  ] LOOP
    EXECUTE format('CREATE TRIGGER product_unit_first_use BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION record_product_unit_row_use()', target_table);
  END LOOP;
END;
$$;

CREATE FUNCTION record_stock_request_unit_use() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE line JSONB;
BEGIN
  -- Stable ordering also prevents two multi-product requests taking first-use
  -- product locks in opposite orders.
  FOR line IN SELECT value FROM jsonb_array_elements(NEW."lines") ORDER BY value->>'productId' LOOP
    IF line->>'productId' IS NOT NULL THEN
      PERFORM record_product_unit_use(NEW."tenantId", line->>'productId', line->'unitSnapshot');
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stock_request_product_unit_use BEFORE INSERT OR UPDATE OF "lines" ON "StockRequest"
FOR EACH ROW EXECUTE FUNCTION record_stock_request_unit_use();

CREATE FUNCTION protect_used_product_unit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."unitUsedAt" IS NOT NULL THEN NEW."unitUsedAt" := OLD."unitUsedAt"; END IF;
  IF OLD."quantityUnit" IS NOT NULL AND (OLD."unitUsedAt" IS NOT NULL OR OLD."stock" <> 0) AND (
    OLD."quantityUnit" IS DISTINCT FROM NEW."quantityUnit" OR
    OLD."contentQuantity" IS DISTINCT FROM NEW."contentQuantity" OR
    OLD."contentUnit" IS DISTINCT FROM NEW."contentUnit"
  ) THEN
    RAISE EXCEPTION 'product_unit_locked: Create a separate product for a different unit or pack size'
      USING ERRCODE = '23514', CONSTRAINT = 'product_unit_locked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER used_product_unit_guard BEFORE UPDATE ON "Product"
FOR EACH ROW EXECUTE FUNCTION protect_used_product_unit();
