import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import { UNIT_SELECT } from '../../services/product-units.js';
import { unitColumns,unitFields } from './product-units.js';
import type { ReportDefinition, ReportRow } from "../types.js";

const allWarehouse: Pick<ReportDefinition, "category" | "workspace" | "audience" | "selfScoped" | "scopeBy"> = {
  category: "warehouse",
  workspace: "warehouse",
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "tenant" as const,
};

const commonFormats = ["xlsx", "pdf"] as const;
const batchStatus = [
  { value: "active", label: "Active" },
  { value: "quarantine", label: "Quarantined" },
  { value: "recalled", label: "Recalled" },
  { value: "expired", label: "Expired" },
];

function text(value: unknown) { return typeof value === "string" && value.trim() ? value.trim() : "—"; }
function number(value: unknown) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
function lines(value: Prisma.JsonValue): Array<Record<string, unknown>> { return Array.isArray(value) ? value.filter(v => !!v && typeof v === "object" && !Array.isArray(v)).map(v => v as unknown as Record<string, unknown>) : []; }

export const currentStockAvailability: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_stock_availability",
  name: "Current Stock Availability",
  description: "Current physical, reserved, usable and held quantities by product and batch.",
  keywords: ["warehouse stock", "available stock", "batch balance", "on hand"],
  formats: [...commonFormats], defaultFormat: "xlsx", filters: ["dateRange", "products", "batches", "status"],
  statusOptions: batchStatus,
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 28 }, { key: "batch", header: "Batch", width: 16 },
    { key: "expiry", header: "Expiry", type: "date", width: 14 }, { key: "status", header: "Status", width: 14 },
    { key: "received", header: "Received", type: "number", width: 12 }, { key: "reserved", header: "Reserved", type: "number", width: 12 },
    { key: "usable", header: "Usable Available", type: "number", width: 16 }, { key: "held", header: "Held", type: "number", width: 12 },
    { key: "fefo", header: "FEFO Position", type: "number", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const batches = await prisma.productBatch.findMany({
      where: ctx.where<Prisma.ProductBatchWhereInput>({
        ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}),
        ...(ctx.filters.batchIds?.length ? { id: { in: ctx.filters.batchIds } } : {}),
        ...(ctx.filters.status ? { status: ctx.filters.status as Prisma.EnumBatchStatusFilter } : {}),
      }),
      include: { product: { select: { name: true, ...UNIT_SELECT } } },
      orderBy: [{ product: { name: "asc" } }, { expiryDate: "asc" }, { firstReceivedAt: "asc" }],
    });
    const ids = batches.map(b => b.id);
    const [orderReservations, requestReservations] = await Promise.all([
      prisma.orderAllocation.groupBy({ by: ["batchId"], where: ctx.where<Prisma.OrderAllocationWhereInput>({ batchId: { in: ids }, state: "reserved" }), _sum: { quantity: true } }),
      prisma.stockRequestMovement.groupBy({ by: ["batchId"], where: ctx.where<Prisma.StockRequestMovementWhereInput>({ batchId: { in: ids }, state: { in: ["reserved", "allocated"] } }), _sum: { quantity: true } }),
    ]);
    const reserved = new Map<string, number>();
    for (const row of [...orderReservations, ...requestReservations]) reserved.set(row.batchId, (reserved.get(row.batchId) ?? 0) + (row._sum.quantity ?? 0));
    const rank = new Map<string, number>();
    for (const batch of batches) rank.set(batch.id, 1 + batches.filter(other => other.productId === batch.productId && (other.expiryDate < batch.expiryDate || (other.expiryDate.getTime() === batch.expiryDate.getTime() && other.firstReceivedAt < batch.firstReceivedAt))).length);
    const now = Date.now();
    return batches.map(batch => {
      const usable = batch.status === "active" && batch.expiryDate.getTime() >= now ? batch.availableQty : 0;
      return { ...unitFields(batch.product), product: batch.product.name, batch: batch.batchNo, expiry: batch.expiryDate, status: batch.status, received: batch.quantity, reserved: reserved.get(batch.id) ?? 0, usable, held: usable ? 0 : batch.availableQty, fefo: usable ? rank.get(batch.id) : null };
    });
  },
};

export const lowStockReorder: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_low_stock_reorder", name: "Low Stock and Reorder", description: "Products below their reorder threshold with the current shortage.",
  keywords: ["low stock", "reorder", "shortage", "replenishment"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["dateRange", "products"],
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 30 }, { key: "category", header: "Category", width: 18 },
    { key: "usable", header: "Usable Stock", type: "number", width: 13 }, { key: "threshold", header: "Reorder Threshold", type: "number", width: 16 },
    { key: "shortage", header: "Shortage", type: "number", width: 12 }, { key: "suggested", header: "Suggested Replenishment", type: "number", width: 22 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const products = await prisma.product.findMany({ where: ctx.where<Prisma.ProductWhereInput>({ ...(ctx.filters.productIds?.length ? { id: { in: ctx.filters.productIds } } : {}) }), orderBy: { name: "asc" } });
    return products.filter(p => p.stock <= p.reorderThreshold).map(p => ({ ...unitFields(p), product: p.name, category: p.category, usable: p.stock, threshold: p.reorderThreshold, shortage: Math.max(0, p.reorderThreshold - p.stock), suggested: Math.max(0, p.reorderThreshold * 2 - p.stock) }));
  },
};

export const batchStockExpiry: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_batch_expiry", name: "Batch Stock and Expiry", description: "FEFO-ordered batches with receipt date, expiry, status and remaining stock.",
  keywords: ["expiry", "near expiry", "FEFO", "batch register"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["dateRange", "products", "batches", "status"], statusOptions: batchStatus,
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 28 }, { key: "batch", header: "Batch", width: 16 }, { key: "receivedAt", header: "First Received", type: "date", width: 15 },
    { key: "expiry", header: "Expiry", type: "date", width: 14 }, { key: "days", header: "Days to Expiry", type: "number", width: 14 }, { key: "status", header: "Status", width: 14 },
    { key: "remaining", header: "Remaining", type: "number", width: 12 }, { key: "fefo", header: "FEFO Position", type: "number", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const batches = await prisma.productBatch.findMany({ where: ctx.where<Prisma.ProductBatchWhereInput>({ ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}), ...(ctx.filters.batchIds?.length ? { id: { in: ctx.filters.batchIds } } : {}), ...(ctx.filters.status ? { status: ctx.filters.status as Prisma.EnumBatchStatusFilter } : {}) }), include: { product: { select: { name: true, ...UNIT_SELECT } } }, orderBy: [{ product: { name: "asc" } }, { expiryDate: "asc" }, { firstReceivedAt: "asc" }] });
    const perProduct = new Map<string, number>();
    const today = Date.now();
    return batches.map(b => { const position = (perProduct.get(b.productId) ?? 0) + 1; perProduct.set(b.productId, position); return { ...unitFields(b.product), product: b.product.name, batch: b.batchNo, receivedAt: b.firstReceivedAt, expiry: b.expiryDate, days: Math.ceil((b.expiryDate.getTime() - today) / 86_400_000), status: b.status, remaining: b.availableQty, fefo: position }; });
  },
};

export const inventoryMovementLedger: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_inventory_movements", name: "Inventory Movement Ledger", description: "Audited warehouse receipts, reservations, releases, dispatches, returns and adjustments.",
  keywords: ["movement", "ledger", "audit", "reservation", "dispatch"], formats: ["xlsx"], defaultFormat: "xlsx", filters: ["month", "dateRange", "products", "batches", "movementTypes"], heavy: true,
  columns: [
    ...unitColumns,
    { key: "at", header: "Date & Time", type: "datetime", width: 20 }, { key: "product", header: "Product", width: 28 }, { key: "batch", header: "Batch", width: 16 },
    { key: "type", header: "Movement", width: 18 }, { key: "delta", header: "Quantity Change", type: "number", width: 16 }, { key: "balance", header: "Balance After", type: "number", width: 14 },
    { key: "location", header: "Location", width: 16 }, { key: "reference", header: "Reference", width: 22 }, { key: "actor", header: "Performed By", width: 22 }, { key: "reason", header: "Reason", width: 30 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.inventoryBatchMovement.findMany({ where: ctx.where<Prisma.InventoryBatchMovementWhereInput>({ occurredAt: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}), ...(ctx.filters.batchIds?.length ? { batchId: { in: ctx.filters.batchIds } } : {}), ...(ctx.filters.movementTypes?.length ? { type: { in: ctx.filters.movementTypes } } : {}), ...(ctx.filters.locationTypes?.length ? { locationType: { in: ctx.filters.locationTypes } } : {}) }), include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } }, orderBy: { occurredAt: "desc" } });
    const actors = await prisma.user.findMany({ where: ctx.where<Prisma.UserWhereInput>({ id: { in: rows.flatMap(r => r.actorId ? [r.actorId] : []) } }), select: { id: true, name: true } });
    const names = new Map(actors.map(a => [a.id, a.name]));
    return rows.map(r => ({ ...unitFields(r.unitSnapshot), at: r.occurredAt, product: r.product.name, batch: r.batch.batchNo, type: r.type.replaceAll("_", " "), delta: r.quantityDelta, balance: r.balanceAfter, location: r.locationType, reference: r.referenceType ? `${r.referenceType}${r.referenceId ? ` · ${r.referenceId.slice(-8)}` : ""}` : "—", actor: r.actorId ? names.get(r.actorId) ?? "Unknown user" : "System", reason: r.reason ?? "—" }));
  },
};

export const goodsReceiptRegister: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_goods_receipts", name: "Goods Receipt Register", description: "All warehouse receipts with product, batch, quantity, source and receiver.",
  keywords: ["GRN", "goods receipt", "receive stock", "inward"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["month", "dateRange", "products", "batches"],
  columns: [
    ...unitColumns,
    { key: "at", header: "Received At", type: "datetime", width: 20 }, { key: "product", header: "Product", width: 28 }, { key: "batch", header: "Batch", width: 16 },
    { key: "quantity", header: "Quantity", type: "number", width: 12 }, { key: "balance", header: "Balance After", type: "number", width: 14 }, { key: "source", header: "Source", width: 20 }, { key: "receiver", header: "Received By", width: 22 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.inventoryBatchMovement.findMany({ where: ctx.where<Prisma.InventoryBatchMovementWhereInput>({ type: "receipt", occurredAt: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}), ...(ctx.filters.batchIds?.length ? { batchId: { in: ctx.filters.batchIds } } : {}) }), include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } }, orderBy: { occurredAt: "desc" } });
    const actors = await prisma.user.findMany({ where: ctx.where<Prisma.UserWhereInput>({ id: { in: rows.flatMap(r => r.actorId ? [r.actorId] : []) } }), select: { id: true, name: true } });
    const names = new Map(actors.map(a => [a.id, a.name]));
    return rows.map(r => ({ ...unitFields(r.unitSnapshot), at: r.occurredAt, product: r.product.name, batch: r.batch.batchNo, quantity: r.quantityDelta, balance: r.balanceAfter, source: r.referenceType?.replaceAll("_", " ") ?? "Warehouse receipt", receiver: r.actorId ? names.get(r.actorId) ?? "Unknown user" : "System" }));
  },
};

export const inventoryExceptions: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_inventory_exceptions", name: "Inventory Exceptions", description: "Open and resolved stock, expiry, recall and reconciliation issues.",
  keywords: ["exception", "reconciliation", "blocked", "recall", "discrepancy"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["month", "dateRange", "products", "batches", "status"],
  statusOptions: [{ value: "open", label: "Open" }, { value: "resolved", label: "Resolved" }],
  columns: [
    { key: "created", header: "Created", type: "datetime", width: 20 }, { key: "product", header: "Product", width: 28 }, { key: "batch", header: "Batch", width: 16 },
    { key: "type", header: "Exception", width: 22 }, { key: "severity", header: "Severity", width: 12 }, { key: "status", header: "Status", width: 12 }, { key: "reference", header: "Reference", width: 22 }, { key: "resolution", header: "Resolution", width: 32 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.inventoryException.findMany({ where: ctx.where<Prisma.InventoryExceptionWhereInput>({ createdAt: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.productIds?.length ? { productId: { in: ctx.filters.productIds } } : {}), ...(ctx.filters.batchIds?.length ? { batchId: { in: ctx.filters.batchIds } } : {}), ...(ctx.filters.status || ctx.filters.exceptionState ? { status: ctx.filters.status ?? ctx.filters.exceptionState } : {}) }), include: { product: { select: { name: true } }, batch: { select: { batchNo: true } } }, orderBy: [{ status: "asc" }, { severity: "desc" }, { createdAt: "desc" }] });
    return rows.map(r => ({ created: r.createdAt, product: r.product.name, batch: r.batch.batchNo, type: r.type.replaceAll("_", " "), severity: r.severity, status: r.status, reference: r.referenceType ? `${r.referenceType}${r.referenceId ? ` · ${r.referenceId.slice(-8)}` : ""}` : "—", resolution: r.resolution ?? "—" }));
  },
};

export const primaryOrderFulfilment: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_order_fulfilment", name: "Primary Order Fulfilment", description: "Approved order quantities through reservation, dispatch, delivery and outstanding stages.",
  keywords: ["primary order", "fulfilment", "backlog", "outstanding", "allocation"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["month", "dateRange", "status"],
  statusOptions: ["waiting_for_stock", "allocated", "partially_dispatched", "dispatched", "in_transit", "partially_delivered", "delivered", "discrepancy"].map(value => ({ value, label: value.replaceAll("_", " ").replace(/\b\w/g, letter => letter.toUpperCase()) })),
  columns: [
    { key: "date", header: "Order Date", type: "date", width: 14 }, { key: "order", header: "Order", width: 16 }, { key: "stockist", header: "Stockist", width: 28 }, { key: "rep", header: "Booked By", width: 22 },
    { key: "product", header: "Product", width: 28 }, ...unitColumns,
    { key: "status", header: "Fulfilment Status", width: 20 }, { key: "age", header: "Age (days)", type: "number", width: 12 }, { key: "ordered", header: "Ordered", type: "number", width: 11 },
    { key: "reserved", header: "Reserved", type: "number", width: 11 }, { key: "dispatched", header: "Dispatched", type: "number", width: 12 }, { key: "delivered", header: "Delivered", type: "number", width: 11 }, { key: "outstanding", header: "Outstanding", type: "number", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.order.findMany({ where: ctx.where<Prisma.OrderWhereInput>({ workflowVersion: 2, approvalStatus: "approved", orderDate: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.status ? { fulfilmentStatus: ctx.filters.status } : {}) }), include: { stockist: { select: { name: true } }, rep: { select: { name: true } }, items: true, allocations: true, shipments: true }, orderBy: { orderDate: "asc" } });
    const now = Date.now();
    const products = await prisma.product.findMany({where:ctx.where<Prisma.ProductWhereInput>({id:{in:[...new Set(rows.flatMap(o=>o.items.map(i=>i.productId)))]}}),select:{id:true,name:true}});
    const productNames = new Map(products.map(p=>[p.id,p.name]));
    return rows.flatMap(o => o.items.map(item => {
      const allocations = o.allocations.filter(a => a.lineId === item.id);
      const ordered = item.quantity + item.freeQty;
      const reserved = allocations.filter(a => a.state === 'reserved').reduce((sum,a)=>sum+a.quantity,0);
      const dispatched = allocations.filter(a => !!a.shipmentId).reduce((sum,a)=>sum+a.quantity,0);
      const deliveredShipments = new Set(o.shipments.filter(s => s.status === 'delivered' || !!s.deliveredAt).map(s=>s.id));
      const delivered = allocations.filter(a=>a.shipmentId && deliveredShipments.has(a.shipmentId)).reduce((sum,a)=>sum+a.quantity,0);
      return {...unitFields(item.unitSnapshot),product:productNames.get(item.productId) ?? item.productId,date:o.orderDate,order:o.orderNumber ?? `ORD-${o.id.slice(-8).toUpperCase()}`,stockist:o.stockist.name,rep:o.rep.name,status:o.fulfilmentStatus.replaceAll('_',' '),age:Math.max(0,Math.floor((now-o.orderDate.getTime())/86_400_000)),ordered,reserved,dispatched,delivered,outstanding:Math.max(0,ordered-delivered)};
    }));
  },
};

export const shipmentDeliveryRegister: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_shipments", name: "Shipment and Delivery Register", description: "Primary-order shipment references, quantities, transport and delivery confirmation.",
  keywords: ["shipment", "delivery", "invoice", "tracking", "dispatch register"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["month", "dateRange", "status"],
  statusOptions: ["dispatched", "in_transit", "delivered", "discrepancy"].map(value => ({ value, label: value.replaceAll("_", " ") })),
  columns: [
    { key: "dispatched", header: "Dispatched At", type: "datetime", width: 20 }, { key: "reference", header: "Shipment", width: 18 }, { key: "order", header: "Order", width: 16 },
    { key: "stockist", header: "Stockist", width: 28 }, { key: "product", header: "Product", width: 28 }, ...unitColumns,
    { key: "status", header: "Status", width: 14 }, { key: "quantity", header: "Quantity", type: "number", width: 10 }, { key: "invoice", header: "Invoice", width: 16 },
    { key: "tracking", header: "Tracking", width: 20 }, { key: "delivered", header: "Delivered At", type: "datetime", width: 20 }, { key: "actor", header: "Dispatched By", width: 22 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const shipments = await prisma.orderShipment.findMany({ where: ctx.where<Prisma.OrderShipmentWhereInput>({ dispatchedAt: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.status ? { status: ctx.filters.status } : {}) }), include: { order: { include: { stockist: { select: { name: true } }, items:{include:{product:{select:{name:true}}}} } } }, orderBy: { dispatchedAt: "desc" } });
    const ids = shipments.map(s => s.id);
    const allocations = await prisma.orderAllocation.findMany({where:ctx.where<Prisma.OrderAllocationWhereInput>({shipmentId:{in:ids}}),select:{shipmentId:true,lineId:true,productId:true,quantity:true}});
    const actors = await prisma.user.findMany({ where: ctx.where<Prisma.UserWhereInput>({ id: { in: shipments.map(s => s.actorId) } }), select: { id: true, name: true } });
    const names = new Map(actors.map(a => [a.id, a.name]));
    return shipments.flatMap(s => {
      const quantities = new Map<string,{productId:string;quantity:number}>();
      for (const allocation of allocations.filter(a=>a.shipmentId === s.id)) {
        const previous=quantities.get(allocation.lineId);
        quantities.set(allocation.lineId,{productId:allocation.productId,quantity:(previous?.quantity ?? 0)+allocation.quantity});
      }
      if (!quantities.size) quantities.set('',{productId:'—',quantity:0});
      return [...quantities].map(([lineId,line])=> {
        const item=s.order.items.find(item=>item.id === lineId);
        return {...unitFields(item?.unitSnapshot),product:item?.product.name ?? line.productId,dispatched:s.dispatchedAt,reference:s.reference,order:s.order.orderNumber ?? `ORD-${s.orderId.slice(-8).toUpperCase()}`,stockist:s.order.stockist.name,status:s.status.replaceAll('_',' '),quantity:line.quantity,invoice:s.invoiceNo ?? '—',tracking:s.tracking ?? '—',delivered:s.deliveredAt,actor:names.get(s.actorId) ?? 'Unknown user'};
      });
    });
  },
};

export const stockRequestFulfilment: ReportDefinition = {
  ...allWarehouse,
  id: "warehouse_stock_requests", name: "Stock Request Fulfilment", description: "Requested, approved, allocated, dispatched, received and outstanding quantities.",
  keywords: ["stock request", "sample request", "replenishment", "fulfilment"], formats: [...commonFormats], defaultFormat: "xlsx", filters: ["month", "dateRange", "status"],
  statusOptions: ["waiting_for_stock", "allocated", "dispatched", "partially_received", "received", "discrepancy"].map(value => ({ value, label: value.replaceAll("_", " ") })),
  columns: [
    { key: "created", header: "Created", type: "date", width: 14 }, { key: "reference", header: "Request", width: 18 }, { key: "purpose", header: "Purpose", width: 14 }, { key: "priority", header: "Priority", width: 12 },
    { key: "product", header: "Product", width: 28 }, ...unitColumns,
    { key: "status", header: "Fulfilment Status", width: 20 }, { key: "requested", header: "Requested", type: "number", width: 12 }, { key: "approved", header: "Approved", type: "number", width: 11 },
    { key: "allocated", header: "Allocated", type: "number", width: 11 }, { key: "dispatched", header: "Dispatched", type: "number", width: 12 }, { key: "received", header: "Received", type: "number", width: 11 }, { key: "outstanding", header: "Outstanding", type: "number", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const requests = await prisma.stockRequest.findMany({ where: ctx.where<Prisma.StockRequestWhereInput>({ createdAt: { gte: ctx.filters.from, lt: ctx.filters.to }, ...(ctx.filters.status ? { fulfilmentStatus: ctx.filters.status } : {}) }), include: { movements: true }, orderBy: { createdAt: "desc" } });
    return requests.flatMap(r => lines(r.lines).map(line => {
      const requested = number(line.requested ?? line.requestedQty ?? line.quantity);
      const approved = number(line.approved ?? line.approvedQty);
      const movements = r.movements.filter(m=>m.productId === line.productId);
      const allocated = movements.reduce((sum,m)=>sum+m.quantity,0);
      const dispatched = movements.filter(m=>['dispatched','received','discrepancy'].includes(m.state)).reduce((sum,m)=>sum+m.quantity,0);
      const received = movements.reduce((sum,m)=>sum+m.receivedQty,0);
      return {...unitFields(line.unitSnapshot),product:text(line.name),created:r.createdAt,reference:r.reference,purpose:text(r.purpose),priority:text(r.priority),status:r.fulfilmentStatus.replaceAll('_',' '),requested,approved,allocated,dispatched,received,outstanding:Math.max(0,approved-received)};
    }));
  },
};

export const warehouseReports: ReportDefinition[] = [
  currentStockAvailability, lowStockReorder, batchStockExpiry, inventoryMovementLedger,
  goodsReceiptRegister, inventoryExceptions, primaryOrderFulfilment,
  shipmentDeliveryRegister, stockRequestFulfilment,
];
