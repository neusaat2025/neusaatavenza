-- Preserve historical ownership; new routing policies do not require one owner.
ALTER TABLE "StockRequestPolicy" ALTER COLUMN "fulfilmentOwnerId" DROP NOT NULL;
