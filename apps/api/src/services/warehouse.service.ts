import { prisma } from "../db.js";
import { accessAtLeast, permissionForUser } from "../routes/rbac.js";
import type { AuthContext } from "../lib/access-control.js";
import { fail } from "./stock-requests.service.js";
import { usableExpiryFloor } from "./inventory-batches.service.js";
import { UNIT_SELECT, quantityBreakdown, quantityText, type UnitMetadata } from './product-units.js';

type Attention = { key: string; severity: "critical" | "warning" | "info"; title: string; detail: string; count: number; href: string; oldestAt: string | null };

export async function warehouseDashboard(user: AuthContext) {
  if (await permissionForUser(user, "warehouse") === "none") fail(403, "Warehouse access is required.");
  const tenantId = user.tenantId;
  const now = new Date();
  const floor = await prisma.$transaction(db => usableExpiryFloor(db, tenantId, now));
  const horizon = new Date(floor.getTime() + 30 * 86_400_000);
  const trendStart = new Date(floor.getTime() - 13 * 86_400_000);
  const open = { tenantId, status: "approved" };
  const countRequests = (states: string[]) => prisma.stockRequest.count({ where: { ...open, fulfilmentStatus: { in: states } } });

  const [waiting, ready, transit, discrepancies, lowStock, expiring, exceptions, reviews, setup,
    recentMovements, usableAggregate, heldBatches, expiredBatches, orderReserved,
    requestReserved, exceptionRows, discrepancyRows, expiryRows, lowStockRows,
    waitingRows, readyRows, setupRows, transitRows, inventoryTrend, orderTrend,
    shipmentTrend, recentBatch, recentShipments] = await Promise.all([
    countRequests(["waiting_for_stock", "partially_received"]), countRequests(["allocated"]),
    countRequests(["dispatched", "in_transit", "partially_received"]), countRequests(["discrepancy"]),
    prisma.product.count({ where: { tenantId, stock: { lte: prisma.product.fields.reorderThreshold } } }),
    prisma.productBatch.count({ where: { tenantId, status: "active", availableQty: { gt: 0 }, expiryDate: { gte: floor, lte: horizon } } }),
    prisma.inventoryException.count({ where: { tenantId, status: "open" } }),
    prisma.stockRequest.count({ where: { tenantId, status: "pending", currentApproverId: user.sub, createdById: { not: user.sub }, requestedForUserId: { not: user.sub } } }),
    prisma.stockRequest.count({ where: { tenantId, status: "pending", stage: "central", lines: { array_contains: [{ catalogStatus: "awaiting_product_setup" }] } } }),
    prisma.stockRequestMovement.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 20, include: { request: { select: { reference: true } } } }),
    prisma.productBatch.groupBy({ by:['productId'], where: { tenantId, status: "active", expiryDate: { gte: floor } }, _sum: { availableQty: true } }),
    prisma.productBatch.groupBy({ by:['productId'], where: { tenantId, status: { in: ["quarantine", "recalled"] } }, _sum: { availableQty: true } }),
    prisma.productBatch.groupBy({ by:['productId'], where: { tenantId, OR: [{ status: "expired" }, { expiryDate: { lt: floor } }] }, _sum: { availableQty: true } }),
    prisma.orderAllocation.groupBy({ by:['productId'], where: { tenantId, state: "reserved" }, _sum: { quantity: true } }),
    prisma.stockRequestMovement.groupBy({ by:['productId'], where: { tenantId, state: { in: ["reserved", "allocated"] } }, _sum: { quantity: true } }),
    prisma.inventoryException.findMany({ where: { tenantId, status: "open" }, orderBy: [{ severity: "desc" }, { createdAt: "asc" }], take: 5, include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } } }),
    prisma.stockRequest.findMany({ where: { ...open, fulfilmentStatus: "discrepancy" }, orderBy: { updatedAt: "asc" }, take: 5, select: { reference: true, updatedAt: true } }),
    prisma.productBatch.findMany({ where: { tenantId, status: "active", availableQty: { gt: 0 }, expiryDate: { gte: floor, lte: horizon } }, orderBy: { expiryDate: "asc" }, take: 5, include: { product: { select: { name: true } } } }),
    prisma.product.findMany({ where: { tenantId, stock: { lte: prisma.product.fields.reorderThreshold } }, orderBy: { stock: "asc" }, take: 5, select: { name: true, stock: true, reorderThreshold: true, ...UNIT_SELECT } }),
    prisma.stockRequest.findMany({ where: { ...open, fulfilmentStatus: { in: ["waiting_for_stock", "partially_received"] } }, orderBy: { updatedAt: "asc" }, take: 5, select: { reference: true, updatedAt: true } }),
    prisma.stockRequest.findMany({ where: { ...open, fulfilmentStatus: "allocated" }, orderBy: { updatedAt: "asc" }, take: 5, select: { reference: true, updatedAt: true } }),
    prisma.stockRequest.findMany({ where: { tenantId, status: "pending", stage: "central", lines: { array_contains: [{ catalogStatus: "awaiting_product_setup" }] } }, orderBy: { updatedAt: "asc" }, take: 5, select: { reference: true, updatedAt: true } }),
    prisma.stockRequest.findMany({ where: { ...open, fulfilmentStatus: { in: ["dispatched", "in_transit"] } }, orderBy: { updatedAt: "asc" }, take: 5, select: { reference: true, updatedAt: true } }),
    prisma.inventoryBatchMovement.findMany({ where: { tenantId, occurredAt: { gte: trendStart }, type: { in: ["receipt", "reservation"] } }, select: { type: true, quantityDelta: true, occurredAt: true,unitSnapshot:true } }),
    prisma.orderAllocation.findMany({ where: { tenantId, createdAt: { gte: trendStart } }, select: { quantity: true, createdAt: true,lineId:true } }),
    prisma.orderShipment.findMany({ where: { tenantId, OR: [{ dispatchedAt: { gte: trendStart } }, { deliveredAt: { gte: trendStart } }] }, select: { id: true, dispatchedAt: true, deliveredAt: true } }),
    prisma.inventoryBatchMovement.findMany({ where: { tenantId }, orderBy: { occurredAt: "desc" }, take: 12, include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } } }),
    prisma.orderShipment.findMany({
      where: { tenantId },
      orderBy: { dispatchedAt: "desc" },
      take: 8,
      include: { order: { include: { stockist: { select: { name: true } } } } },
    }),
  ]);
  const stockGroups=[...usableAggregate,...heldBatches,...expiredBatches];
  const reservedGroups=[...orderReserved,...requestReserved];
  const [unitProducts,trendItems]=await Promise.all([
    prisma.product.findMany({where:{tenantId,id:{in:[...new Set([...stockGroups,...reservedGroups].map(row=>row.productId))]}},select:{id:true,...UNIT_SELECT}}),
    prisma.orderItem.findMany({where:{id:{in:[...new Set(orderTrend.map(row=>row.lineId))]},order:{tenantId}},select:{id:true,unitSnapshot:true}}),
  ]);
  const unitsById=new Map(unitProducts.map(product=>[product.id,product]));
  const trendUnits=new Map(trendItems.map(item=>[item.id,item.unitSnapshot as UnitMetadata | undefined]));
  const stockBreakdown=(rows:typeof stockGroups)=>quantityBreakdown(rows.map(row=>({quantity:row._sum.availableQty ?? 0,product:unitsById.get(row.productId)})));
  const usableBreakdown=stockBreakdown(usableAggregate), heldBreakdown=stockBreakdown(heldBatches), expiredBreakdown=stockBreakdown(expiredBatches);
  const reservedBreakdown=quantityBreakdown(reservedGroups.map(row=>({quantity:row._sum.quantity ?? 0,product:unitsById.get(row.productId)})));

  const cards = [
    { key: "waiting", label: "Waiting for stock / allocation", count: waiting, href: "/stock-requests?view=fulfilment&status=waiting_for_stock" },
    { key: "ready", label: "Ready to dispatch", count: ready, href: "/stock-requests?view=fulfilment&status=allocated" },
    { key: "transit", label: "In transit", count: transit, href: "/stock-requests?view=fulfilment&status=in_transit" },
    { key: "discrepancies", label: "Receipt discrepancies", count: discrepancies, href: "/stock-requests?view=fulfilment&status=discrepancy" },
    { key: "low_stock", label: "Low-stock products", count: lowStock, href: "/inventory?tab=company&lowStock=true" },
    { key: "expiry", label: "Batches expiring in 30 days", count: expiring, href: "/batches?expiringWithinDays=30&status=active" },
    { key: "inventory_exceptions", label: "Expiry & stock exceptions", count: exceptions, href: "/batches?view=exceptions" },
  ];
  if (setup) cards.push({ key: "catalogue", label: "Product setup required", count: setup, href: "/stock-requests?view=catalogue" });
  if (reviews) cards.push({ key: "reviews", label: "Assigned reviews", count: reviews, href: "/stock-requests?view=assigned&status=pending" });

  const orderStates = ["waiting_for_stock", "allocated", "partially_dispatched", "dispatched", "in_transit", "partially_delivered", "discrepancy"];
  let orderPipeline: Array<{ key: string; label: string; count: number; href: string }> = [];
  if (await permissionForUser(user, "order_fulfilment") !== "none") {
    const totals = await prisma.order.groupBy({ by: ["fulfilmentStatus"], where: { tenantId, workflowVersion: 2, approvalStatus: "approved", status: { notIn: ["cancelled", "delivered"] } }, _count: true });
    orderPipeline = orderStates.map(state => ({ key: state, label: state.replaceAll("_", " "), count: totals.find(t => t.fulfilmentStatus === state)?._count ?? 0, href: `/order-fulfilment?view=fulfilment&state=${state}` }));
    for (const item of orderPipeline) cards.push({ key: `orders_${item.key}`, label: `Orders: ${item.label}`, count: item.count, href: item.href });
  }

  const attention: Attention[] = [];
  if (exceptionRows.length) attention.push({ key: "exceptions", severity: exceptionRows.some(r => r.severity === "critical") ? "critical" : "warning", title: `${exceptions} open inventory exception${exceptions === 1 ? "" : "s"}`, detail: `${exceptionRows[0]!.product.name} · ${exceptionRows[0]!.batch.batchNo} · ${exceptionRows[0]!.type.replaceAll("_", " ")}`, count: exceptions, href: "/batches?view=exceptions", oldestAt: exceptionRows.at(-1)?.createdAt.toISOString() ?? null });
  if (discrepancyRows.length) attention.push({ key: "discrepancies", severity: "critical", title: `${discrepancies} receipt discrepanc${discrepancies === 1 ? "y" : "ies"}`, detail: `Oldest: ${discrepancyRows[0]!.reference}`, count: discrepancies, href: "/stock-requests?view=fulfilment&status=discrepancy", oldestAt: discrepancyRows[0]!.updatedAt.toISOString() });
  if (expiryRows.length) attention.push({ key: "expiry", severity: "warning", title: `${expiring} batch${expiring === 1 ? "" : "es"} expire within 30 days`, detail: `${expiryRows[0]!.product.name} · ${expiryRows[0]!.batchNo}`, count: expiring, href: "/batches?expiringWithinDays=30&status=active", oldestAt: expiryRows[0]!.expiryDate.toISOString() });
  if (lowStockRows.length) attention.push({ key: "low_stock", severity: "warning", title: `${lowStock} low-stock product${lowStock === 1 ? "" : "s"}`, detail: `${lowStockRows[0]!.name}: ${quantityText(lowStockRows[0]!.stock, lowStockRows[0]!)} available / ${quantityText(lowStockRows[0]!.reorderThreshold, lowStockRows[0]!)} threshold`, count: lowStock, href: "/inventory?tab=company&lowStock=true", oldestAt: null });
  if (waitingRows.length) attention.push({ key: "waiting", severity: "warning", title: `${waiting} request${waiting === 1 ? "" : "s"} waiting for stock`, detail: `Oldest: ${waitingRows[0]!.reference}`, count: waiting, href: "/stock-requests?view=fulfilment&status=waiting_for_stock", oldestAt: waitingRows[0]!.updatedAt.toISOString() });
  if (readyRows.length) attention.push({ key: "ready", severity: "info", title: `${ready} request${ready === 1 ? "" : "s"} ready to dispatch`, detail: `Next: ${readyRows[0]!.reference}`, count: ready, href: "/stock-requests?view=fulfilment&status=allocated", oldestAt: readyRows[0]!.updatedAt.toISOString() });
  if (setupRows.length) attention.push({ key: "setup", severity: "info", title: `${setup} product setup hold${setup === 1 ? "" : "s"}`, detail: `Next: ${setupRows[0]!.reference}`, count: setup, href: "/stock-requests?view=catalogue", oldestAt: setupRows[0]!.updatedAt.toISOString() });
  if (transitRows.length) attention.push({ key: "transit", severity: "info", title: `${transit} request${transit === 1 ? "" : "s"} in transit`, detail: `Oldest: ${transitRows[0]!.reference}`, count: transit, href: "/stock-requests?view=fulfilment&status=in_transit", oldestAt: transitRows[0]!.updatedAt.toISOString() });

  const dayKey = (date: Date) => date.toISOString().slice(0, 10);
  const throughput = Array.from({ length: 14 }, (_, index) => { const date = new Date(trendStart.getTime() + index * 86_400_000); return { date: dayKey(date), receipts: 0, allocations: 0, dispatches: 0, deliveries: 0,receiptCount:0,allocationCount:0,receiptBreakdown:[] as ReturnType<typeof quantityBreakdown>,allocationBreakdown:[] as ReturnType<typeof quantityBreakdown> }; });
  const byDay = new Map(throughput.map(row => [row.date, row]));
  for (const movement of inventoryTrend) { const row = byDay.get(dayKey(movement.occurredAt)); if (row && movement.type === "receipt") row.receipts += Math.max(0, movement.quantityDelta); }
  for (const allocation of orderTrend) { const row = byDay.get(dayKey(allocation.createdAt)); if (row) row.allocations += allocation.quantity; }
  for (const shipment of shipmentTrend) { const dispatch = byDay.get(dayKey(shipment.dispatchedAt)); if (dispatch) dispatch.dispatches += 1; if (shipment.deliveredAt) { const delivery = byDay.get(dayKey(shipment.deliveredAt)); if (delivery) delivery.deliveries += 1; } }
  for (const row of throughput) {
    const receipts=inventoryTrend.filter(m=>m.type === 'receipt' && dayKey(m.occurredAt) === row.date);
    const allocations=orderTrend.filter(m=>dayKey(m.createdAt) === row.date);
    row.receiptCount=receipts.length;row.allocationCount=allocations.length;
    row.receiptBreakdown=quantityBreakdown(receipts.map(m=>({quantity:Math.max(0,m.quantityDelta),product:m.unitSnapshot as UnitMetadata | undefined})));
    row.allocationBreakdown=quantityBreakdown(allocations.map(m=>({quantity:m.quantity,product:trendUnits.get(m.lineId) ?? undefined})));
  }

  const recentActivity = [
    ...recentBatch.map(m => ({ id: `batch:${m.id}`, type: "inventory", title: `${m.type.replaceAll("_", " ")} · ${m.product.name}`, detail: `${m.batch.batchNo} · ${m.quantityDelta > 0 ? "+" : ""}${quantityText(m.quantityDelta, m.unitSnapshot as UnitMetadata | undefined)}`, occurredAt: m.occurredAt.toISOString(), href: `/batches?batch=${m.batchId}` })),
    ...recentShipments.map(s => ({ id: `shipment:${s.id}`, type: "shipment", title: `${s.status.replaceAll("_", " ")} · ${s.reference}`, detail: s.order.stockist.name, occurredAt: (s.deliveredAt ?? s.dispatchedAt).toISOString(), href: `/order-fulfilment?order=${s.orderId}` })),
  ].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 20);

  const reserved = reservedGroups.reduce((sum,row)=>sum+(row._sum.quantity ?? 0),0);
  const usable = usableAggregate.reduce((sum,row)=>sum+(row._sum.availableQty ?? 0),0);
  const pendingFulfilment = waiting + ready + transit + discrepancies + orderPipeline.reduce((sum, row) => sum + row.count, 0);
  const quickActions = [
    { key: "receive", label: "Receive stock", description: "Record a batch receipt", href: "/inventory?tab=company", icon: "receive" },
    { key: "orders", label: "Fulfil orders", description: "Allocate and dispatch", href: "/order-fulfilment", icon: "orders" },
    { key: "requests", label: "Fulfil requests", description: "Process stock requests", href: "/stock-requests?view=fulfilment", icon: "requests" },
    { key: "batches", label: "Manage batches", description: "Expiry and FEFO control", href: "/batches", icon: "batches" },
    ...(accessAtLeast(await permissionForUser(user, "warehouse_reports"), "read") ? [{ key: "reports", label: "Run reports", description: "Excel and PDF reports", href: "/warehouse-reports", icon: "reports" }] : []),
  ];

  return {
    generatedAt: now.toISOString(), cards, recentMovements,
    summary: { usableStock: usable, reservedStock: reserved,usableBreakdown,reservedBreakdown, lowStockProducts: lowStock, expiringBatches: expiring, openExceptions: exceptions, pendingFulfilment },
    attention: attention.slice(0, 8),
    pipelines: { stockRequests: cards.filter(card => ["waiting", "ready", "transit", "discrepancies"].includes(card.key)), orders: orderPipeline },
    throughput, stockHealth: { usable, reserved, held:heldBatches.reduce((sum,row)=>sum+(row._sum.availableQty ?? 0),0), expired:expiredBatches.reduce((sum,row)=>sum+(row._sum.availableQty ?? 0),0),usableBreakdown,reservedBreakdown,heldBreakdown,expiredBreakdown },
    quickActions, recentActivity,
  };
}
