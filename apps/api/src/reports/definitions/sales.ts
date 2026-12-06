import type { OrderStatus, Prisma, SecondaryOrderStatus } from "@prisma/client";

import { prisma } from "../../db.js";
import { amount, money } from "./shared.js";
import { unitColumns, unitFields, productPresentationKey } from './product-units.js';
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Sales — primary and secondary.
 *
 * The distinction is the spine of Indian pharma commercial reporting and the
 * schema models it as two separate tables:
 *
 * - **`Order`** is *primary* — the company selling in to a stockist. It carries
 *   GST breakdown and the four flat payment columns.
 * - **`SecondaryOrder`** is *secondary* — the stockist selling out to a chemist.
 *   This is also what the app's **POB** feature writes to: there is no `Pob`
 *   model, and mobile posts proof-of-business to `/secondary-orders`. So "POB
 *   report" and "secondary sales report" are the same rows under two names, and
 *   both names are in the keywords so either search finds it.
 *
 * Comparing the two is how channel stuffing shows up: primary far ahead of
 * secondary means stock sitting in the trade rather than reaching patients.
 *
 * Two limits worth stating rather than papering over:
 *
 * - **There is no `Payment` or `Collection` ledger.** `Order` has `paidAmount`,
 *   `paymentMode`, `paymentDate` and `paymentRef` — one payment per order, no
 *   history, no part-payments. So there is a receivables position report but no
 *   collection register and no ageing buckets.
 * - **`OrderItem.schemeId` is a bare column with no foreign key**, so scheme
 *   names have to be resolved separately and a deleted scheme leaves an id
 *   behind.
 */

/** Line value after discount, before tax. */
function lineValue(quantity: number, rate: number, discountPct: number): number {
  return quantity * rate * (1 - discountPct / 100);
}

export const primarySalesRegister: ReportDefinition = {
  id: "primary_sales_register",
  name: "Primary Sales Register",
  description: "Orders booked on stockists — value, tax, status and payment position.",
  category: "sales",
  keywords: ["primary", "sell in", "stockist order", "invoice", "primary sales"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "stockists", "status"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "date", header: "Order Date", type: "date", width: 14 },
    { key: "invoiceNo", header: "Invoice No", width: 16 },
    { key: "stockist", header: "Stockist", width: 28 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "status", header: "Status", width: 13 },
    { key: "taxableValue", header: "Taxable", type: "money", width: 14 },
    { key: "totalGst", header: "GST", type: "money", width: 13 },
    { key: "totalValue", header: "Total", type: "money", width: 14 },
    { key: "paidAmount", header: "Paid", type: "money", width: 13 },
    { key: "balance", header: "Balance", type: "money", width: 13 },
    { key: "paymentMode", header: "Payment Mode", width: 13 },
    { key: "deliveryDate", header: "Delivery", type: "date", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.OrderWhereInput = {
      orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as OrderStatus } : {}),
    };

    const orders = await prisma.order.findMany({
      where: ctx.where(filter),
      select: {
        orderDate: true,
        invoiceNo: true,
        status: true,
        taxableValue: true,
        totalGst: true,
        totalValue: true,
        totalValueWithGst: true,
        paidAmount: true,
        paymentMode: true,
        deliveryDate: true,
        stockist: { select: { name: true } },
        rep: { select: { name: true } },
      },
      orderBy: [{ orderDate: "asc" }],
    });

    return orders.map((o) => {
      // `totalValueWithGst` is the invoice figure where it was computed;
      // `totalValue` is the fallback for rows written before it existed.
      const gross = money(o.totalValueWithGst) ?? amount(o.totalValue);
      return {
        date: o.orderDate,
        invoiceNo: o.invoiceNo,
        stockist: o.stockist?.name ?? "—",
        rep: o.rep?.name ?? "—",
        status: o.status.replace(/_/g, " "),
        taxableValue: money(o.taxableValue),
        totalGst: money(o.totalGst),
        totalValue: gross,
        paidAmount: money(o.paidAmount),
        balance: gross - amount(o.paidAmount),
        paymentMode: o.paymentMode ?? "—",
        deliveryDate: o.deliveryDate,
      };
    });
  },
};

export const secondarySalesRegister: ReportDefinition = {
  id: "secondary_sales_register",
  name: "Secondary Sales / POB Register",
  description: "Doctor, Chemist and Farm bookings, with priced value and unquoted custom quantities separated.",
  category: "sales",
  keywords: [
    "POB",
    "proof of business",
    "secondary",
    "sell out",
    "chemist order",
    "secondary sales",
  ],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "chemists", "status"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "date", header: "Order Date", type: "date", width: 14 },
    { key: "invoiceNo", header: "Invoice No", width: 16 },
    { key: "customerType", header: "Customer Type", width: 16 },
    { key: "chemist", header: "Customer", width: 28 },
    { key: "unquotedQuantity", header: "Units Awaiting Quote", type: "number", width: 20 },
    { key: "stockist", header: "Billed Through", width: 24 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "status", header: "Status", width: 13 },
    { key: "scheme", header: "Scheme", width: 20 },
    { key: "totalValue", header: "Priced Value", type: "money", width: 14 },
    { key: "totalGst", header: "GST", type: "money", width: 13 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.SecondaryOrderWhereInput = {
      orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
      ...(ctx.filters.status ? { status: ctx.filters.status as SecondaryOrderStatus } : {}),
    };

    const orders = await prisma.secondaryOrder.findMany({
      where: ctx.where(filter),
      select: {
        orderDate: true,
        invoiceNo: true,
        status: true,
        totalValue: true,
        totalGst: true,
        customerType: true,
        customerSnapshot: true,
        customLines: true,
        chemist: { select: { name: true } },
        stockist: { select: { name: true } },
        rep: { select: { name: true } },
        scheme: { select: { name: true } },
      },
      orderBy: [{ orderDate: "asc" }],
    });

    return orders.map((o) => ({
      date: o.orderDate,
      invoiceNo: o.invoiceNo,
      customerType: o.customerType,
      chemist: (o.customerSnapshot as { name?: string } | null)?.name ?? o.chemist?.name ?? "—",
      unquotedQuantity: Array.isArray(o.customLines) ? o.customLines.reduce<number>((n, l) => n + Number((l as { quantity?: number } | null)?.quantity ?? 0), 0) : 0,
      stockist: o.stockist?.name ?? "—",
      rep: o.rep?.name ?? "—",
      status: o.status.replace(/_/g, " "),
      scheme: o.scheme?.name ?? "—",
      totalValue: money(o.totalValue),
      totalGst: money(o.totalGst),
    }));
  },
};

export const primaryVsSecondary: ReportDefinition = {
  id: "primary_vs_secondary",
  name: "Primary vs Secondary Comparison",
  description:
    "Sell-in against sell-out per representative — the gap that exposes stock sitting in the trade.",
  category: "sales",
  keywords: ["primary vs secondary", "sell in sell out", "channel", "stuffing", "comparison"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "primaryOrders", header: "Primary Orders", type: "number", width: 14 },
    { key: "primaryValue", header: "Primary Value", type: "money", width: 16 },
    { key: "secondaryOrders", header: "Secondary Orders", type: "number", width: 16 },
    { key: "secondaryValue", header: "Secondary Value", type: "money", width: 16 },
    { key: "gap", header: "Gap", type: "money", width: 14 },
    { key: "ratio", header: "Secondary / Primary", type: "percent", width: 18 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const window = { gte: ctx.filters.from, lt: ctx.filters.to };

    const [primary, secondary] = await Promise.all([
      prisma.order.findMany({
        where: ctx.where<Prisma.OrderWhereInput>({
          orderDate: window,
          // Cancelled and draft orders are not sales; counting them would flatter
          // the primary side of the comparison this report exists to make.
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: { totalValue: true, rep: { select: { id: true, name: true } } },
      }),
      prisma.secondaryOrder.findMany({
        where: ctx.where<Prisma.SecondaryOrderWhereInput>({
          orderDate: window,
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: { totalValue: true, rep: { select: { id: true, name: true } } },
      }),
    ]);

    type Row = {
      rep: string;
      primaryOrders: number;
      primaryValue: number;
      secondaryOrders: number;
      secondaryValue: number;
    }
    const byRep = new Map<string, Row>();
    const blank = (name: string): Row => ({
      rep: name,
      primaryOrders: 0,
      primaryValue: 0,
      secondaryOrders: 0,
      secondaryValue: 0,
    });

    for (const o of primary) {
      const id = o.rep?.id ?? "?";
      const row = byRep.get(id) ?? blank(o.rep?.name ?? "—");
      row.primaryOrders += 1;
      row.primaryValue += amount(o.totalValue);
      byRep.set(id, row);
    }
    for (const o of secondary) {
      const id = o.rep?.id ?? "?";
      const row = byRep.get(id) ?? blank(o.rep?.name ?? "—");
      row.secondaryOrders += 1;
      row.secondaryValue += amount(o.totalValue);
      byRep.set(id, row);
    }

    return [...byRep.values()]
      .map((r) => ({
        ...r,
        gap: r.primaryValue - r.secondaryValue,
        // Null rather than 0 or infinity where nothing was sold in: a rep with no
        // primary has no ratio, which is not the same as a ratio of zero.
        ratio: r.primaryValue > 0 ? r.secondaryValue / r.primaryValue : null,
      }))
      .sort((a, b) => a.rep.localeCompare(b.rep));
  },
};

export const productWiseSales: ReportDefinition = {
  id: "product_wise_sales",
  name: "Product-wise Sales",
  description: "Units and value per product across primary and secondary, with free goods.",
  category: "sales",
  keywords: ["product wise", "brand wise", "SKU", "product sales", "brand sales"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  heavy: true,
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 30 },
    { key: "primaryQty", header: "Primary Units", type: "number", width: 14 },
    { key: "primaryValue", header: "Primary Value", type: "money", width: 16 },
    { key: "secondaryQty", header: "Secondary Units", type: "number", width: 15 },
    { key: "secondaryValue", header: "Secondary Value", type: "money", width: 16 },
    { key: "freeQty", header: "Free Units", type: "number", width: 12 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const window = { gte: ctx.filters.from, lt: ctx.filters.to };
    const productFilter = ctx.filters.productIds?.length
      ? { productId: { in: ctx.filters.productIds } }
      : {};

    // The line items hang off the orders, so the scope is applied to the order
    // and the items are read through it.
    const [primary, secondary] = await Promise.all([
      prisma.order.findMany({
        where: ctx.where<Prisma.OrderWhereInput>({
          orderDate: window,
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: {
          items: {
            where: productFilter,
            select: {
              quantity: true,
              freeQty: true,
              unitPrice: true,
              discount: true,
              productId:true, unitSnapshot:true,
              product: { select: { name: true } },
            },
          },
        },
      }),
      prisma.secondaryOrder.findMany({
        where: ctx.where<Prisma.SecondaryOrderWhereInput>({
          orderDate: window,
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: {
          items: {
            where: productFilter,
            select: {
              quantity: true,
              freeQty: true,
              ptr: true,
              discount: true,
              productId:true, unitSnapshot:true,
              product: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    type Row = ReturnType<typeof unitFields> & {
      product: string;
      primaryQty: number;
      primaryValue: number;
      secondaryQty: number;
      secondaryValue: number;
      freeQty: number;
    }
    const byProduct = new Map<string, Row>();
    const get = (key:string, name: string, snapshot:unknown): Row =>
      byProduct.get(key) ??
      {
        ...unitFields(snapshot),
        product: name,
        primaryQty: 0,
        primaryValue: 0,
        secondaryQty: 0,
        secondaryValue: 0,
        freeQty: 0,
      };

    for (const order of primary) {
      for (const item of order.items) {
        const name = item.product?.name ?? "—";
        const key = productPresentationKey(item.productId,item.unitSnapshot);
        const row = get(key,name,item.unitSnapshot);
        row.primaryQty += item.quantity;
        row.primaryValue += lineValue(item.quantity, amount(item.unitPrice), amount(item.discount));
        row.freeQty += item.freeQty;
        byProduct.set(key, row);
      }
    }
    for (const order of secondary) {
      for (const item of order.items) {
        const name = item.product?.name ?? "—";
        const key = productPresentationKey(item.productId,item.unitSnapshot);
        const row = get(key,name,item.unitSnapshot);
        row.secondaryQty += item.quantity;
        // Secondary lines price at PTR, primary at unit price — different
        // columns because they are different points in the channel.
        row.secondaryValue += lineValue(item.quantity, amount(item.ptr), amount(item.discount));
        row.freeQty += item.freeQty;
        byProduct.set(key, row);
      }
    }

    return [...byProduct.values()].sort((a, b) => b.primaryValue - a.primaryValue);
  },
};

export const stockistWiseSales: ReportDefinition = {
  id: "stockist_wise_sales",
  name: "Stockist-wise Sales",
  description: "Primary value per stockist, with orders, payment received and balance.",
  category: "sales",
  keywords: ["stockist wise", "distributor", "party wise", "stockist sales"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "stockists"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "stockist", header: "Stockist", width: 30 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "orders", header: "Orders", type: "number", width: 10 },
    { key: "value", header: "Value", type: "money", width: 16 },
    { key: "paid", header: "Paid", type: "money", width: 15 },
    { key: "balance", header: "Balance", type: "money", width: 15 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const orders = await prisma.order.findMany({
      where: ctx.where<Prisma.OrderWhereInput>({
        orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
        status: { notIn: ["draft", "cancelled"] },
      }),
      select: {
        totalValue: true,
        totalValueWithGst: true,
        paidAmount: true,
        stockist: { select: { id: true, name: true, territory: true, city: true } },
      },
    });

    type Row = {
      stockist: string;
      territory: string;
      orders: number;
      value: number;
      paid: number;
    }
    const byStockist = new Map<string, Row>();

    for (const o of orders) {
      const id = o.stockist?.id ?? "?";
      const row =
        byStockist.get(id) ??
        {
          stockist: o.stockist?.name ?? "—",
          territory: o.stockist?.territory ?? o.stockist?.city ?? "—",
          orders: 0,
          value: 0,
          paid: 0,
        };
      row.orders += 1;
      row.value += money(o.totalValueWithGst) ?? amount(o.totalValue);
      row.paid += amount(o.paidAmount);
      byStockist.set(id, row);
    }

    return [...byStockist.values()]
      .map((r) => ({ ...r, balance: r.value - r.paid }))
      .sort((a, b) => b.value - a.value);
  },
};

export const chemistWiseSales: ReportDefinition = {
  id: "chemist_wise_sales",
  name: "Chemist-wise Sales",
  description: "Secondary value per chemist — where the sell-out actually happened.",
  category: "sales",
  keywords: ["chemist wise", "retailer", "outlet", "sell out", "chemist sales"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "chemists"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "chemist", header: "Chemist", width: 30 },
    { key: "tier", header: "Class", width: 8 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "orders", header: "Orders", type: "number", width: 10 },
    { key: "value", header: "Value", type: "money", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const orders = await prisma.secondaryOrder.findMany({
      where: ctx.where<Prisma.SecondaryOrderWhereInput>({
        customerType: "chemist",
        orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
        status: { notIn: ["draft", "cancelled"] },
      }),
      select: {
        totalValue: true,
        chemist: { select: { id: true, name: true, tier: true, territory: true, city: true } },
      },
    });

    type Row = {
      chemist: string;
      tier: string;
      territory: string;
      orders: number;
      value: number;
    }
    const byChemist = new Map<string, Row>();

    for (const o of orders) {
      const id = o.chemist?.id ?? "?";
      const row =
        byChemist.get(id) ??
        {
          chemist: o.chemist?.name ?? "—",
          // The one typed tier in the schema — `Chemist.tier` is an enum, while
          // Doctor and Farm store theirs as free text.
          tier: o.chemist?.tier ?? "—",
          territory: o.chemist?.territory ?? o.chemist?.city ?? "—",
          orders: 0,
          value: 0,
        };
      row.orders += 1;
      row.value += amount(o.totalValue);
      byChemist.set(id, row);
    }

    return [...byChemist.values()].sort((a, b) => b.value - a.value);
  },
};

export const gstSummary: ReportDefinition = {
  id: "gst_summary",
  name: "GST Summary",
  description: "CGST, SGST and IGST on primary order lines, by product.",
  category: "sales",
  keywords: ["GST", "tax", "CGST", "SGST", "IGST", "tax summary"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["admin"],
  scopeBy: "rep",
  heavy: true,
  columns: [
    { key: "product", header: "Product", width: 30 },
    { key: "gstPercent", header: "GST %", type: "number", width: 9 },
    { key: "taxable", header: "Taxable Value", type: "money", width: 16 },
    { key: "cgst", header: "CGST", type: "money", width: 13 },
    { key: "sgst", header: "SGST", type: "money", width: 13 },
    { key: "igst", header: "IGST", type: "money", width: 13 },
    { key: "totalTax", header: "Total Tax", type: "money", width: 14 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const orders = await prisma.order.findMany({
      where: ctx.where<Prisma.OrderWhereInput>({
        orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
        status: { notIn: ["draft", "cancelled"] },
      }),
      select: {
        items: {
          select: {
            quantity: true,
            unitPrice: true,
            discount: true,
            gstPercent: true,
            cgst: true,
            sgst: true,
            igst: true,
            product: { select: { name: true } },
          },
        },
      },
    });

    type Row = {
      product: string;
      gstPercent: number | null;
      taxable: number;
      cgst: number;
      sgst: number;
      igst: number;
    }
    const rows = new Map<string, Row>();

    for (const order of orders) {
      for (const item of order.items) {
        const name = item.product?.name ?? "—";
        const rate = money(item.gstPercent);
        // Keyed by product *and* rate: the same product can be billed at
        // different rates over time, and merging them would misstate both.
        const key = `${name}|${rate ?? "?"}`;
        const row =
          rows.get(key) ??
          { product: name, gstPercent: rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };

        row.taxable += lineValue(item.quantity, amount(item.unitPrice), amount(item.discount));
        row.cgst += amount(item.cgst);
        row.sgst += amount(item.sgst);
        row.igst += amount(item.igst);
        rows.set(key, row);
      }
    }

    return [...rows.values()]
      .map((r) => ({ ...r, totalTax: r.cgst + r.sgst + r.igst }))
      .sort((a, b) => a.product.localeCompare(b.product));
  },
};

export const orderStatusPending: ReportDefinition = {
  id: "order_status_pending",
  name: "Order Status / Pending Dispatch",
  description: "Orders not yet delivered, with how long they have been waiting.",
  category: "sales",
  keywords: ["pending", "dispatch", "in transit", "order status", "exception", "fulfilment"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "stockists"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  columns: [
    { key: "date", header: "Order Date", type: "date", width: 14 },
    { key: "ageDays", header: "Age (days)", type: "number", width: 12 },
    { key: "invoiceNo", header: "Invoice No", width: 16 },
    { key: "stockist", header: "Stockist", width: 28 },
    { key: "rep", header: "Representative", width: 22 },
    { key: "status", header: "Status", width: 14 },
    { key: "value", header: "Value", type: "money", width: 15 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const orders = await prisma.order.findMany({
      where: ctx.where<Prisma.OrderWhereInput>({
        orderDate: { gte: ctx.filters.from, lt: ctx.filters.to },
        status: { notIn: ["delivered", "cancelled", "draft"] },
      }),
      select: {
        orderDate: true,
        invoiceNo: true,
        status: true,
        totalValue: true,
        totalValueWithGst: true,
        stockist: { select: { name: true } },
        rep: { select: { name: true } },
      },
    });

    const now = Date.now();
    return orders
      .map((o) => ({
        date: o.orderDate,
        ageDays: Math.floor((now - o.orderDate.getTime()) / 86_400_000),
        invoiceNo: o.invoiceNo,
        stockist: o.stockist?.name ?? "—",
        rep: o.rep?.name ?? "—",
        status: o.status.replace(/_/g, " "),
        value: money(o.totalValueWithGst) ?? money(o.totalValue),
      }))
      // Oldest first: the orders in trouble are at the top.
      .sort((a, b) => b.ageDays - a.ageDays);
  },
};

export const outstandingReceivables: ReportDefinition = {
  id: "outstanding_receivables",
  name: "Outstanding & Credit Exposure",
  description:
    "Stockist balances against credit limit and terms — the receivables position, not an ageing.",
  category: "sales",
  keywords: ["outstanding", "receivable", "credit", "overdue payment", "exposure", "collection"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["territories", "stockists"],
  audience: ["manager", "admin"],
  // Balances live on the stockist master, which carries a territory.
  scopeBy: "territory",
  columns: [
    { key: "stockist", header: "Stockist", width: 30 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "outstanding", header: "Outstanding", type: "money", width: 16 },
    { key: "creditLimit", header: "Credit Limit", type: "money", width: 15 },
    { key: "headroom", header: "Headroom", type: "money", width: 15 },
    { key: "creditDays", header: "Credit Days", type: "number", width: 12 },
    { key: "overLimit", header: "Over Limit", width: 11 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // A position, not an ageing. There is no `Payment` ledger — `Order` carries
    // a single `paidAmount` with no history — so buckets like 30/60/90 cannot be
    // computed and are deliberately absent rather than faked.
    const stockists = await prisma.stockist.findMany({
      where: ctx.where<Prisma.StockistWhereInput>({ isActive: true }),
      select: {
        name: true,
        territory: true,
        city: true,
        outstandingBalance: true,
        creditLimit: true,
        creditDays: true,
      },
    });

    return stockists
      .map((s) => {
        const outstanding = amount(s.outstandingBalance);
        const limit = amount(s.creditLimit);
        return {
          stockist: s.name,
          territory: s.territory ?? s.city ?? "—",
          outstanding,
          creditLimit: limit,
          headroom: limit - outstanding,
          creditDays: s.creditDays,
          overLimit: limit > 0 && outstanding > limit ? "Yes" : "No",
        };
      })
      .sort((a, b) => b.outstanding - a.outstanding);
  },
};

export const freeGoodsAndDiscount: ReportDefinition = {
  id: "free_goods_discount",
  name: "Free Goods & Discount Analysis",
  description: "Discount given and free units issued per product, across both channels.",
  category: "sales",
  keywords: ["free goods", "discount", "scheme cost", "bonus", "margin"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["month", "dateRange", "reps", "territories", "products"],
  audience: ["manager", "admin"],
  scopeBy: "rep",
  heavy: true,
  columns: [
    ...unitColumns,
    { key: "product", header: "Product", width: 30 },
    { key: "billedQty", header: "Billed Units", type: "number", width: 13 },
    { key: "freeQty", header: "Free Units", type: "number", width: 12 },
    { key: "freePct", header: "Free %", type: "percent", width: 10 },
    { key: "grossValue", header: "Gross Value", type: "money", width: 15 },
    { key: "discountValue", header: "Discount Given", type: "money", width: 16 },
    { key: "netValue", header: "Net Value", type: "money", width: 15 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const window = { gte: ctx.filters.from, lt: ctx.filters.to };
    const productFilter = ctx.filters.productIds?.length
      ? { productId: { in: ctx.filters.productIds } }
      : {};

    const [primary, secondary] = await Promise.all([
      prisma.order.findMany({
        where: ctx.where<Prisma.OrderWhereInput>({
          orderDate: window,
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: {
          items: {
            where: productFilter,
            select: {
              quantity: true,
              freeQty: true,
              unitPrice: true,
              discount: true,
              productId:true, unitSnapshot:true,
              product: { select: { name: true } },
            },
          },
        },
      }),
      prisma.secondaryOrder.findMany({
        where: ctx.where<Prisma.SecondaryOrderWhereInput>({
          orderDate: window,
          status: { notIn: ["draft", "cancelled"] },
        }),
        select: {
          items: {
            where: productFilter,
            select: {
              quantity: true,
              freeQty: true,
              ptr: true,
              discount: true,
              schemeDiscount: true,
              productId:true, unitSnapshot:true,
              product: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    type Row = ReturnType<typeof unitFields> & {
      product: string;
      billedQty: number;
      freeQty: number;
      grossValue: number;
      discountValue: number;
    }
    const rows = new Map<string, Row>();
    const get = (key:string, name: string, snapshot:unknown): Row =>
      rows.get(key) ??
      { ...unitFields(snapshot), product: name, billedQty: 0, freeQty: 0, grossValue: 0, discountValue: 0 };

    const add = (productId:string, snapshot:unknown, name: string, qty: number, free: number, rate: number, discountPct: number) => {
      const key = productPresentationKey(productId,snapshot);
      const row = get(key,name,snapshot);
      const gross = qty * rate;
      row.billedQty += qty;
      row.freeQty += free;
      row.grossValue += gross;
      row.discountValue += gross * (discountPct / 100);
      rows.set(key, row);
    };

    for (const order of primary) {
      for (const i of order.items) {
        add(i.productId,i.unitSnapshot,i.product?.name ?? "—", i.quantity, i.freeQty, amount(i.unitPrice), amount(i.discount));
      }
    }
    for (const order of secondary) {
      for (const i of order.items) {
        // Secondary lines carry two discounts: the line discount and the scheme
        // discount. Both are a cost of the sale, so both count.
        add(
          i.productId,i.unitSnapshot,
          i.product?.name ?? "—",
          i.quantity,
          i.freeQty,
          amount(i.ptr),
          amount(i.discount) + amount(i.schemeDiscount),
        );
      }
    }

    return [...rows.values()]
      .map((r) => ({
        ...r,
        // Free units as a share of what was actually billed — the figure a
        // commercial manager reads as "what did this scheme cost us".
        freePct: r.billedQty > 0 ? r.freeQty / r.billedQty : null,
        netValue: r.grossValue - r.discountValue,
      }))
      .sort((a, b) => b.grossValue - a.grossValue);
  },
};

/**
 * Incentive payouts for schemes whose period overlaps the chosen month or dates.
 * Amounts are what the scheme worked out, any adjustment, and the payout.
 */
const IST_OFFSET = 330 * 60_000;

export const incentivePayoutRegister: ReportDefinition = {
  id: "incentive_payout_register",
  name: "Incentive Payout Register",
  description: "Each rep's incentive per scheme: target, sales, achievement, earned, adjustment, payout and payment.",
  category: "sales",
  keywords: ["incentive", "payout", "bonus", "commission", "slab", "reward"],
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["month", "reps"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "rep",
  columns: [
    { key: "rep", header: "Representative", width: 24 },
    { key: "scheme", header: "Scheme", width: 26 },
    { key: "period", header: "Period", width: 11 },
    { key: "target", header: "Target", type: "money", width: 12 },
    { key: "sales", header: "Sales", type: "money", width: 12 },
    { key: "achievement", header: "Achieved %", type: "number", width: 11 },
    { key: "earned", header: "Earned", type: "money", width: 12 },
    { key: "adjustment", header: "Adjustment", type: "money", width: 12 },
    { key: "payout", header: "Payout", type: "money", width: 12 },
    { key: "status", header: "Status", width: 12 },
    { key: "paidRef", header: "Paid Ref.", width: 16 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const rows = await prisma.incentivePayout.findMany({
      // Report days are UTC midnights; sales-target periods start at India midnight
      // (target-period.ts). Compared as is, November would catch 5½ hours of December.
      where: ctx.where<Prisma.IncentivePayoutWhereInput>({
        scheme: { periodStart: { lt: new Date(ctx.filters.to.getTime() - IST_OFFSET) }, periodEnd: { gt: new Date(ctx.filters.from.getTime() - IST_OFFSET) } },
      }),
      select: {
        measures: true, gross: true, adjustment: true, net: true, status: true, paidReference: true,
        rep: { select: { name: true } }, scheme: { select: { name: true, periodKey: true } },
      },
      orderBy: [{ scheme: { periodStart: "asc" } }, { rep: { name: "asc" } }],
    });
    const STATUS: Record<string, string> = { computed: "Waiting", approved: "Approved", rejected: "Not approved", paid: "Paid" };
    return rows.map((p) => {
      const m = (p.measures ?? {}) as { target?: number; sales?: number; achievementPct?: number | null };
      return {
        rep: p.rep.name, scheme: p.scheme.name, period: p.scheme.periodKey, target: m.target ?? 0, sales: m.sales ?? 0,
        achievement: m.achievementPct ?? null, earned: money(p.gross), adjustment: money(p.adjustment), payout: money(p.net),
        status: STATUS[p.status] ?? p.status, paidRef: p.paidReference,
      };
    });
  },
};

export const salesReports: ReportDefinition[] = [
  incentivePayoutRegister,
  primarySalesRegister,
  secondarySalesRegister,
  primaryVsSecondary,
  productWiseSales,
  stockistWiseSales,
  chemistWiseSales,
  gstSummary,
  orderStatusPending,
  outstandingReceivables,
  freeGoodsAndDiscount,
];
