import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../db.js";
import { UNIT_SELECT, unitMetadata, unitSnapshot, assertUnitVersion } from '../services/product-units.js';
import { randomUUID } from "node:crypto";
import { allocateBatchStock, InventoryControlError, releaseBatchStock } from "../services/inventory-batches.service.js";

const MoveBody = z.object({
  unitVersion: z.number().int().nonnegative().optional(),
  doctorId: z.string(),
  productId: z.string(),
  batchId: z.string().optional(),
  quantity: z.number().int().min(1).max(10000),
  repId: z.string().optional(),
  routeId: z.string().optional(),
  visitId: z.string().optional(),
  note: z.string().max(300).optional(),
  mutationId: z.string().min(8).max(150).optional(),
});

const AlertsQuery = z.object({
  repId: z.string().optional(),
  territoryId: z.string().optional(),
});

export const doctorInventoryRoutes: FastifyPluginAsync = async (app) => {
  app.get("/:doctorId", { preHandler: app.authenticate }, async (req, reply) => {
    const { doctorId } = req.params as { doctorId: string };
    const { tenantId } = req.user;

    const doctor = await prisma.doctor.findFirst({ where: { id: doctorId, tenantId }, select: { id: true, name: true } });
    if (!doctor) return reply.code(404).send({ error: "Doctor not found" });

    const [balances, txns] = await Promise.all([
      prisma.doctorInventoryBalance.findMany({
        where: { tenantId, doctorId },
        include: {
          product: { select: { id: true, name: true, category: true, stock: true, reorderThreshold: true, ...UNIT_SELECT } },
        },
        orderBy: [{ quantity: "asc" }, { updatedAt: "desc" }],
      }),
      prisma.doctorInventoryTxn.findMany({
        where: { tenantId, doctorId },
        include: {
          product: { select: { id: true, name: true } },
          batch: { select: { id: true, batchNo: true, expiryDate: true, status: true } },
          rep: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);

    return {
      doctor,
      balances: balances.map((b) => ({
        id: b.id,
        productId: b.productId,
        productName: b.product.name,
        ...unitMetadata(b.product),
        category: b.product.category,
        quantity: b.quantity,
        warehouseStock: b.product.stock,
        reorderThreshold: b.product.reorderThreshold,
        updatedAt: b.updatedAt,
      })),
      txns: txns.map((t) => ({
        id: t.id,
        type: t.type,
        quantity: t.quantity,
        unitSnapshot: t.unitSnapshot ?? unitSnapshot(),
        productId: t.productId,
        productName: t.product.name,
        batch: t.batch,
        rep: t.rep,
        note: t.note,
        createdAt: t.createdAt,
      })),
    };
  });

  app.post("/issue", { preHandler: app.requireRole(["mr", "manager", "admin", "super_admin"]) }, async (req, reply) => {
    const parsed = MoveBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const body = parsed.data;

    const doctor = await prisma.doctor.findFirst({ where: { id: body.doctorId, tenantId }, select: { id: true } });
    if (!doctor) return reply.code(404).send({ error: "Doctor not found" });

    const actorMeta = {
      actorRole: req.user.role,
      actorIp: req.ip,
      actorUserAgent: String(req.headers["user-agent"] ?? "").slice(0, 300) || null,
    };

    const productExists = await prisma.product.findFirst({ where: { id: body.productId, tenantId }, select: { id: true, ...UNIT_SELECT } });
    if (!productExists) return reply.code(404).send({ error: "Product not found" });
    assertUnitVersion(body, productExists);

    try {
      const result = await prisma.$transaction(async (tx) => {
        const mutationId = body.mutationId ?? randomUUID();
        const prior = await tx.inventoryBatchMovement.findFirst({ where: { tenantId, idempotencyKey: { startsWith: `doctor_inventory:${body.doctorId}:${mutationId}:reserve:` } } });
        if (prior) {
          const [balance, product] = await Promise.all([
            tx.doctorInventoryBalance.findFirst({ where: { tenantId, doctorId: body.doctorId, productId: body.productId } }),
            tx.product.findUnique({ where: { id: body.productId }, select: { stock: true } }),
          ]);
          return { balance, txnId: null, allocations: [], productStock: product?.stock ?? 0, replayed: true };
        }
        const allocation = await allocateBatchStock(tx, { tenantId, productId: body.productId, quantity: body.quantity,
          actorId: sub, referenceType: "doctor_inventory", referenceId: body.doctorId, mutationId,
          requestedBatchId: body.batchId, movementType: "doctor_issue" });

        const balance = await tx.doctorInventoryBalance.upsert({
          where: { doctorId_productId: { doctorId: body.doctorId, productId: body.productId } },
          create: {
            tenantId,
            doctorId: body.doctorId,
            productId: body.productId,
            quantity: body.quantity,
          },
          update: {
            quantity: { increment: body.quantity },
          },
        });

        const txns = [];
        for (const allocated of allocation.allocations) txns.push(await tx.doctorInventoryTxn.create({ data: {
            tenantId,
            doctorId: body.doctorId,
            productId: body.productId,
            batchId: allocated.batchId,
            repId: body.repId ?? sub,
            routeId: body.routeId,
            visitId: body.visitId,
            type: "issue",
            quantity: allocated.quantity,
            unitSnapshot: unitSnapshot(productExists),
            note: body.note,
            ...actorMeta,
          } }));

        const product = await tx.product.findUnique({ where: { id: body.productId }, select: { stock: true } });
        return { balance, txnId: txns[0]?.id, allocations: allocation.allocations, productStock: product?.stock ?? 0 };
      });

      return reply.code(201).send({ ok: true, ...result });
    } catch (error) {
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      return reply.code(500).send({ error: "Failed to issue inventory" });
    }
  });

  app.post("/return", { preHandler: app.requireRole(["mr", "manager", "admin", "super_admin"]) }, async (req, reply) => {
    const parsed = MoveBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.flatten() });
    const { tenantId, sub } = req.user;
    const body = parsed.data;
    if (!body.batchId) return reply.code(400).send({ error: "batch_required", message: "Select the physical batch being returned so expired stock cannot re-enter usable inventory." });
    const productUnits = await prisma.product.findFirst({ where: { id: body.productId, tenantId }, select: UNIT_SELECT });
    if (!productUnits) return reply.code(404).send({ error: "Product not found" });
    assertUnitVersion(body, productUnits);

    const actorMeta = {
      actorRole: req.user.role,
      actorIp: req.ip,
      actorUserAgent: String(req.headers["user-agent"] ?? "").slice(0, 300) || null,
    };

    try {
      const result = await prisma.$transaction(async (tx) => {
        const mutationId = body.mutationId ?? randomUUID();
        const prior = await tx.inventoryBatchMovement.findUnique({ where: { tenantId_idempotencyKey: { tenantId, idempotencyKey: `doctor_inventory_return:${body.doctorId}:${mutationId}:release:${body.batchId}` } } });
        if (prior) {
          const [balance, product] = await Promise.all([
            tx.doctorInventoryBalance.findFirst({ where: { tenantId, doctorId: body.doctorId, productId: body.productId }, select: { id: true, quantity: true } }),
            tx.product.findUniqueOrThrow({ where: { id: body.productId }, select: { stock: true } }),
          ]);
          return { balance, productStock: product.stock, txnId: null, replayed: true };
        }
        const [issued, returned] = await Promise.all([
          tx.doctorInventoryTxn.aggregate({ where: { tenantId, doctorId: body.doctorId, productId: body.productId, batchId: body.batchId, type: "issue" }, _sum: { quantity: true } }),
          tx.doctorInventoryTxn.aggregate({ where: { tenantId, doctorId: body.doctorId, productId: body.productId, batchId: body.batchId, type: "return" }, _sum: { quantity: true } }),
        ]);
        if ((issued._sum.quantity ?? 0) - (returned._sum.quantity ?? 0) < body.quantity) throw new Error("RETURN_EXCEEDS_BATCH_BALANCE");
        const decremented = await tx.doctorInventoryBalance.updateMany({
          where: {
            tenantId,
            doctorId: body.doctorId,
            productId: body.productId,
            quantity: { gte: body.quantity },
          },
          data: { quantity: { decrement: body.quantity } },
        });
        if (decremented.count === 0) {
          throw new Error("RETURN_EXCEEDS_DOCTOR_BALANCE");
        }

        await releaseBatchStock(tx, { tenantId, productId: body.productId, batchId: body.batchId!, quantity: body.quantity,
          actorId: sub, referenceType: "doctor_inventory_return", referenceId: body.doctorId,
          mutationId, reason: body.note });
        const productRow = await tx.product.findUniqueOrThrow({ where: { id: body.productId }, select: { stock: true } });

        const txn = await tx.doctorInventoryTxn.create({
          data: {
            tenantId,
            doctorId: body.doctorId,
            productId: body.productId,
            batchId: body.batchId,
            repId: body.repId ?? sub,
            routeId: body.routeId,
            visitId: body.visitId,
            type: "return",
            quantity: body.quantity,
            unitSnapshot: unitSnapshot(productUnits),
            note: body.note,
            ...actorMeta,
          },
        });

        const balance = await tx.doctorInventoryBalance.findFirst({
          where: { tenantId, doctorId: body.doctorId, productId: body.productId },
          select: { id: true, quantity: true },
        });

        return { balance, productStock: productRow.stock, txnId: txn.id };
      });

      return reply.code(201).send({ ok: true, ...result });
    } catch (error) {
      if ((error as Error).message === "RETURN_EXCEEDS_DOCTOR_BALANCE") {
        return reply.code(400).send({ error: "Return quantity exceeds doctor balance" });
      }
      if ((error as Error).message === "RETURN_EXCEEDS_BATCH_BALANCE") {
        return reply.code(400).send({ error: "Return quantity exceeds the doctor's balance for this batch" });
      }
      if (error instanceof InventoryControlError) return reply.code(error.statusCode).send({ error: error.code, message: error.message, details: error.details });
      return reply.code(500).send({ error: "Failed to return inventory" });
    }
  });

  app.get("/alerts/low-stock", { preHandler: app.requireRole(["manager", "admin", "super_admin"]) }, async (req) => {
    const parsed = AlertsQuery.safeParse(req.query);
    if (!parsed.success) return { alerts: [] };

    const { tenantId } = req.user;
    let targetCities: string[] = [];

    if (parsed.data.territoryId) {
      const t = await prisma.territory.findFirst({
        where: { id: parsed.data.territoryId, tenantId },
        select: { city: true },
      });
      if (t) targetCities = [t.city];
    } else if (parsed.data.repId) {
      const assignments = await prisma.repTerritoryAssignment.findMany({
        where: { tenantId, repId: parsed.data.repId },
        include: { territory: { select: { city: true } } },
      });
      targetCities = Array.from(new Set(assignments.map((a) => a.territory.city)));
    }

    const doctors = await prisma.doctor.findMany({
      where: {
        tenantId,
        ...(targetCities.length ? { city: { in: targetCities } } : {}),
      },
      select: { id: true },
    });
    const doctorIds = doctors.map((d) => d.id);

    const allProducts = await prisma.product.findMany({
      where: { tenantId },
      select: { id: true, name: true, stock: true, reorderThreshold: true },
    });
    const lowProducts = allProducts.filter((p) => p.stock <= p.reorderThreshold);

    const alerts = await Promise.all(
      lowProducts.map(async (p) => {
        const balances = doctorIds.length
          ? await prisma.doctorInventoryBalance.count({
              where: {
                tenantId,
                productId: p.id,
                doctorId: { in: doctorIds },
                quantity: { lte: 2 },
              },
            })
          : 0;

        return {
          productId: p.id,
          productName: p.name,
          stock: p.stock,
          reorderThreshold: p.reorderThreshold,
          impactedDoctors: balances,
        };
      }),
    );

    return { alerts: alerts.filter((a) => a.impactedDoctors > 0 || a.stock <= a.reorderThreshold) };
  });

  app.get("/suggestions/route/:routeId", { preHandler: app.authenticate }, async (req, reply) => {
    const { routeId } = req.params as { routeId: string };
    const { tenantId } = req.user;

    const route = await prisma.route.findFirst({
      where: { id: routeId, tenantId },
      include: {
        waypoints: {
          include: {
            doctor: { select: { id: true, name: true } },
          },
          orderBy: { order: "asc" },
        },
      },
    });
    if (!route) return reply.code(404).send({ error: "Route not found" });

    const products = await prisma.product.findMany({
      where: { tenantId, stock: { gt: 0 } },
      orderBy: { stock: "desc" },
      take: 8,
      select: { id: true, name: true, stock: true },
    });

    const doctorIds = route.waypoints.map((w) => w.doctorId);
    const balances = doctorIds.length
      ? await prisma.doctorInventoryBalance.findMany({
          where: { tenantId, doctorId: { in: doctorIds } },
          select: { doctorId: true, productId: true, quantity: true },
        })
      : [];

    const byDoctor = new Map<string, Array<{ productId: string; quantity: number }>>();
    for (const b of balances) {
      const arr = byDoctor.get(b.doctorId) ?? [];
      arr.push({ productId: b.productId, quantity: b.quantity });
      byDoctor.set(b.doctorId, arr);
    }

    const suggestions = route.waypoints.map((w) => {
      const doctorBalances = byDoctor.get(w.doctorId) ?? [];
      if (doctorBalances.length === 0) {
        return {
          doctorId: w.doctorId,
          doctorName: w.doctor.name,
          suggestion: "starter_kit",
          items: products.slice(0, 3).map((p) => ({ productId: p.id, productName: p.name, suggestQty: 2 })),
        };
      }

      const low = doctorBalances
        .filter((b) => b.quantity <= 2)
        .slice(0, 5)
        .map((b) => {
          const p = products.find((x) => x.id === b.productId);
          return {
            productId: b.productId,
            productName: p?.name ?? "Unknown",
            currentQty: b.quantity,
            suggestQty: Math.max(5 - b.quantity, 1),
          };
        });

      return {
        doctorId: w.doctorId,
        doctorName: w.doctor.name,
        suggestion: low.length ? "refill" : "ok",
        items: low,
      };
    });

    return { routeId: route.id, suggestions };
  });
};
