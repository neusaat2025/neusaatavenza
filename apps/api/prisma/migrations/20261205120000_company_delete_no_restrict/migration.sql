-- Company deletion (Step 5). These keys were RESTRICT, which stopped a company
-- with real data from being deleted.
--
-- They become NO ACTION, DEFERRABLE INITIALLY IMMEDIATE. Day to day nothing
-- changes: deleting one product, batch, stockist or person that still has
-- records is refused at once, exactly as before. Only the company delete
-- (services/platform/company-delete.service.ts) runs SET CONSTRAINTS ALL
-- DEFERRED, so these are checked at commit, when every row of the company has
-- gone. (Plain NO ACTION is not enough: PostgreSQL runs each cascade level as
-- its own statement and checks it before the sibling rows are deleted.)
--
-- Strike and UnlockRequest now cascade from Tenant like every other company table.

ALTER TABLE "ChemistInventory" DROP CONSTRAINT "ChemistInventory_productId_fkey", ADD CONSTRAINT "ChemistInventory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "CoveragePlan" DROP CONSTRAINT "CoveragePlan_repId_fkey", ADD CONSTRAINT "CoveragePlan_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Dcr" DROP CONSTRAINT "Dcr_repId_fkey", ADD CONSTRAINT "Dcr_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "DetailingPlan" DROP CONSTRAINT "DetailingPlan_assetId_fkey", ADD CONSTRAINT "DetailingPlan_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "DetailingAsset"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "DetailingSession" DROP CONSTRAINT "DetailingSession_repId_fkey", ADD CONSTRAINT "DetailingSession_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "DoctorCallCadence" DROP CONSTRAINT "DoctorCallCadence_repId_fkey", ADD CONSTRAINT "DoctorCallCadence_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Expense" DROP CONSTRAINT "Expense_repId_fkey", ADD CONSTRAINT "Expense_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InventoryBatchMovement" DROP CONSTRAINT "InventoryBatchMovement_batchId_fkey", ADD CONSTRAINT "InventoryBatchMovement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InventoryBatchMovement" DROP CONSTRAINT "InventoryBatchMovement_productId_fkey", ADD CONSTRAINT "InventoryBatchMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InventoryException" DROP CONSTRAINT "InventoryException_batchId_fkey", ADD CONSTRAINT "InventoryException_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "InventoryException" DROP CONSTRAINT "InventoryException_productId_fkey", ADD CONSTRAINT "InventoryException_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Order" DROP CONSTRAINT "Order_repId_fkey", ADD CONSTRAINT "Order_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Order" DROP CONSTRAINT "Order_stockistId_fkey", ADD CONSTRAINT "Order_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "OrderAllocation" DROP CONSTRAINT "OrderAllocation_batchId_fkey", ADD CONSTRAINT "OrderAllocation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "OrderAllocation" DROP CONSTRAINT "OrderAllocation_productId_fkey", ADD CONSTRAINT "OrderAllocation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "OrderItem" DROP CONSTRAINT "OrderItem_productId_fkey", ADD CONSTRAINT "OrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "OrderPayment" DROP CONSTRAINT "OrderPayment_orderId_fkey", ADD CONSTRAINT "OrderPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "ProductBatch" DROP CONSTRAINT "ProductBatch_productId_fkey", ADD CONSTRAINT "ProductBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SalesTarget" DROP CONSTRAINT "SalesTarget_setById_fkey", ADD CONSTRAINT "SalesTarget_setById_fkey" FOREIGN KEY ("setById") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Sample" DROP CONSTRAINT "Sample_productId_fkey", ADD CONSTRAINT "Sample_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SamplePlan" DROP CONSTRAINT "SamplePlan_batchId_fkey", ADD CONSTRAINT "SamplePlan_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SamplePlan" DROP CONSTRAINT "SamplePlan_productId_fkey", ADD CONSTRAINT "SamplePlan_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SampleStockTxn" DROP CONSTRAINT "SampleStockTxn_batchId_fkey", ADD CONSTRAINT "SampleStockTxn_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SampleStockTxn" DROP CONSTRAINT "SampleStockTxn_productId_fkey", ADD CONSTRAINT "SampleStockTxn_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SecondaryOrder" DROP CONSTRAINT "SecondaryOrder_repId_fkey", ADD CONSTRAINT "SecondaryOrder_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SecondaryOrder" DROP CONSTRAINT "SecondaryOrder_stockistId_fkey", ADD CONSTRAINT "SecondaryOrder_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "SecondaryOrderItem" DROP CONSTRAINT "SecondaryOrderItem_productId_fkey", ADD CONSTRAINT "SecondaryOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "StockistCreditMovement" DROP CONSTRAINT "StockistCreditMovement_actorId_fkey", ADD CONSTRAINT "StockistCreditMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "StockistCreditMovement" DROP CONSTRAINT "StockistCreditMovement_orderId_fkey", ADD CONSTRAINT "StockistCreditMovement_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "StockistCreditMovement" DROP CONSTRAINT "StockistCreditMovement_paymentId_fkey", ADD CONSTRAINT "StockistCreditMovement_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "OrderPayment"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "StockistCreditMovement" DROP CONSTRAINT "StockistCreditMovement_stockistId_fkey", ADD CONSTRAINT "StockistCreditMovement_stockistId_fkey" FOREIGN KEY ("stockistId") REFERENCES "Stockist"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "StockistInventory" DROP CONSTRAINT "StockistInventory_productId_fkey", ADD CONSTRAINT "StockistInventory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "Strike" DROP CONSTRAINT "Strike_tenantId_fkey", ADD CONSTRAINT "Strike_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "TerritorySampleStock" DROP CONSTRAINT "TerritorySampleStock_batchId_fkey", ADD CONSTRAINT "TerritorySampleStock_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ProductBatch"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "TerritorySampleStock" DROP CONSTRAINT "TerritorySampleStock_productId_fkey", ADD CONSTRAINT "TerritorySampleStock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "TourPlan" DROP CONSTRAINT "TourPlan_repId_fkey", ADD CONSTRAINT "TourPlan_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "TravelClaim" DROP CONSTRAINT "TravelClaim_connectionId_fkey", ADD CONSTRAINT "TravelClaim_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "HrmsPayrollConnection"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "TravelClaim" DROP CONSTRAINT "TravelClaim_employeeId_fkey", ADD CONSTRAINT "TravelClaim_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
ALTER TABLE "UnlockRequest" DROP CONSTRAINT "UnlockRequest_tenantId_fkey", ADD CONSTRAINT "UnlockRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE "Visit" DROP CONSTRAINT "Visit_repId_fkey", ADD CONSTRAINT "Visit_repId_fkey" FOREIGN KEY ("repId") REFERENCES "User"(id) ON UPDATE CASCADE ON DELETE NO ACTION DEFERRABLE INITIALLY IMMEDIATE;
