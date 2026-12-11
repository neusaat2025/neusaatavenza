/**
 * Field-sales demo data for one company: used by the production demo company
 * (services/demo/build-demo-company.ts, rebuilt nightly) and by the local
 * `prisma/seed-demo.ts`. Dates are relative to now, so the data stays current.
 * Covers: territories, org units, principals, products, batches, doctors,
 * routes, tour plans, coverage, visits, location trails, daily trails,
 * integrity, RCPA, prescriptions, DCRs, expenses, samples, stockists,
 * chemists, orders, secondary orders, inventory, trade schemes,
 * e-detailing, events, targets, predictions, badges, alerts, AI insights.
 */
import {
  PrismaClient, Role, DcrStatus, VisitStatus, ExpenseStatus,
  InventoryTxnType, OrderStatus, SecondaryOrderStatus, BatchStatus,
  SchemeType, ChemistTier, PaymentMode, TourPlanStatus, WorkType,
  OrgUnitType, DetailingAssetType, type User,
  EventType, EventRegStatus, MissedReason,
} from "@prisma/client";
import bcrypt from "bcryptjs";
import { uploadFile } from "../../lib/storage.js";
import { transferToTerritory } from "../sample-stock.service.js";
import { transitionTourPlan } from "../tour-plan-revisions.service.js";
import { demoDeckPdf, demoSlidePng } from "./demo-files.js";

let prisma: PrismaClient;

/* ─── PRNG ──────────────────────────────────────────────────────────────── */
let _seed = 42;
function rand()   { _seed = (_seed * 9301 + 49297) % 233280; return _seed / 233280; }
function pick<T>(a: readonly T[]): T { return a[Math.floor(rand() * a.length)] as T; }
function int(lo: number, hi: number) { return Math.floor(rand() * (hi - lo + 1)) + lo; }
function jitter(base: number, r = 0.01) { return base + (rand() - 0.5) * r * 2; }
function daysAgo(n: number) { return new Date(Date.now() - n * 86_400_000); }
function hoursAgo(n: number) { return new Date(Date.now() - n * 3_600_000); }
function monthKey(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }
function weekOf(d = new Date()) {
  const monday = new Date(d);
  monday.setDate(d.getDate() - d.getDay() + 1);
  return monday.toISOString().slice(0, 10);
}

/* ─── STATIC DATA ────────────────────────────────────────────────────────── */
const TERRITORIES = [
  { name: "Bangalore East", city: "Bangalore", latMin: 12.93, latMax: 13.05, lngMin: 77.62, lngMax: 77.78 },
  { name: "Bangalore West", city: "Bangalore", latMin: 12.93, latMax: 13.05, lngMin: 77.48, lngMax: 77.62 },
  { name: "Chennai North",  city: "Chennai",   latMin: 13.08, latMax: 13.20, lngMin: 80.18, lngMax: 80.32 },
  { name: "Chennai South",  city: "Chennai",   latMin: 12.95, latMax: 13.08, lngMin: 80.18, lngMax: 80.32 },
] as const;

const CLINICS = [
  { city: "Bangalore", address: "Indiranagar 100ft Rd",   lat: 12.9716, lng: 77.6412 },
  { city: "Bangalore", address: "Koramangala 5th Block",  lat: 12.9352, lng: 77.6245 },
  { city: "Bangalore", address: "Whitefield Main Rd",     lat: 12.9698, lng: 77.7499 },
  { city: "Bangalore", address: "Jayanagar 4th Block",    lat: 12.9250, lng: 77.5838 },
  { city: "Bangalore", address: "Malleshwaram 8th Cross", lat: 13.0035, lng: 77.5710 },
  { city: "Bangalore", address: "Rajajinagar 2nd Block",  lat: 12.9947, lng: 77.5551 },
  { city: "Bangalore", address: "HSR Layout Sector 1",    lat: 12.9116, lng: 77.6473 },
  { city: "Bangalore", address: "BTM Layout 2nd Stage",   lat: 12.9166, lng: 77.6101 },
  { city: "Bangalore", address: "Electronic City Phase 1",lat: 12.8399, lng: 77.6770 },
  { city: "Bangalore", address: "Yelahanka New Town",     lat: 13.1007, lng: 77.5963 },
  { city: "Chennai",   address: "T Nagar Pondy Bazaar",   lat: 13.0418, lng: 80.2341 },
  { city: "Chennai",   address: "Adyar Gandhi Nagar",     lat: 13.0012, lng: 80.2565 },
  { city: "Chennai",   address: "Anna Nagar 2nd Avenue",  lat: 13.0850, lng: 80.2101 },
  { city: "Chennai",   address: "Velachery Main Rd",      lat: 12.9815, lng: 80.2180 },
  { city: "Chennai",   address: "Mylapore Luz Corner",    lat: 13.0358, lng: 80.2707 },
  { city: "Chennai",   address: "Nungambakkam High Rd",   lat: 13.0569, lng: 80.2425 },
  { city: "Chennai",   address: "Tambaram West",          lat: 12.9249, lng: 80.1000 },
  { city: "Chennai",   address: "Porur Trunk Rd",         lat: 13.0358, lng: 80.1567 },
  { city: "Chennai",   address: "Perambur High Rd",       lat: 13.1167, lng: 80.2333 },
  { city: "Chennai",   address: "Ambattur Estate",        lat: 13.0982, lng: 80.1600 },
];

const HOSPITALS = [
  "Apollo Hospital", "Manipal Hospital", "Fortis Health", "Narayana Health",
  "Columbia Asia", "Sakra World", "Aster CMI", "Sankara Nethralaya",
  "MIOT International", "SIMS Hospital", "Kauvery Hospital", "Gleneagles",
];

const DOCTOR_FIRST = [
  "Dr. Anand", "Dr. Suresh", "Dr. Lakshmi", "Dr. Rajesh", "Dr. Meera",
  "Dr. Vikram", "Dr. Sunita", "Dr. Karthik", "Dr. Deepa", "Dr. Sanjay",
  "Dr. Aishwarya", "Dr. Naveen", "Dr. Pooja", "Dr. Ramesh", "Dr. Bhavna",
  "Dr. Hemant", "Dr. Rekha", "Dr. Mohan", "Dr. Shobha", "Dr. Arjun",
  "Dr. Kavitha", "Dr. Prasad", "Dr. Usha", "Dr. Ganesh", "Dr. Divya",
];
const DOCTOR_LAST = [
  "Iyer", "Reddy", "Sharma", "Menon", "Pillai", "Krishnan", "Rao", "Nair",
  "Subramanian", "Bhat", "Hegde", "Shetty", "Murthy", "Kulkarni", "Joshi",
  "Patel", "Acharya", "Gowda", "Verma", "Desai",
];
const SPECIALTIES = ["Cardiologist", "Diabetologist", "GP", "Pulmonologist", "Neurologist", "Oncologist", "Orthopedic"] as const;
const TIERS = ["A", "B", "C"] as const;

const COMPETITOR_BRANDS = [
  { brand: "CardioTone",  company: "Sun Pharma",     product: "Atorvastatin 40mg" },
  { brand: "GlucoFix",   company: "Cipla",           product: "Metformin 500mg" },
  { brand: "NeuroPrime",  company: "Dr. Reddy's",    product: "Pregabalin 75mg" },
  { brand: "PulmoEase",  company: "Lupin",           product: "Montelukast 10mg" },
  { brand: "HeartSafe",  company: "Torrent",         product: "Ramipril 5mg" },
  { brand: "DiabShield", company: "Zydus Cadila",    product: "Sitagliptin 100mg" },
];

const VISIT_NOTES = [
  "Discussed Q3 prescription targets. Doctor receptive to HeartGuard.",
  "Sample box delivered. Doctor requested product brochures.",
  "Doctor requested CME invitation for next month.",
  "Followed up on adverse-event protocol. No issues reported.",
  "Reviewed competitor product placement at clinic.",
  "New clinic opened — first visit. Introduced product range.",
  "Doctor inquired about patient assistance programme.",
  "Left samples; reception staff informed. Doctor unavailable.",
  "Good meeting — doctor agreed to try product with 3 patients.",
  "Discussed dosage protocol for elderly patients.",
];

/** Products that are also free samples, and units put on each Headquarter shelf. */
const DEMO_SAMPLE_PRODUCTS = 6;
const DEMO_SHELF_UNITS = 80;

export interface DemoPerson { email: string; name: string }
export interface SfaPeople {
  password: string;
  manager: DemoPerson;
  /** Field reps; the first is the one most screens show. */
  reps: DemoPerson[];
}

/* ─── MAIN ───────────────────────────────────────────────────────────────── */
export async function seedDemoSfa(client: PrismaClient, tenantId: string, people: SfaPeople, log: (message: string) => void = console.log) {
  prisma = client;
  _seed = 42; // the same data every time
  const console = { log, error: log };
  const password = people.password;

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!tenant) throw new Error(`Company ${tenantId} not found.`);

  /* ── wipe previous demo data (never touches users/tenant) ── */
  console.log("[demo] clearing previous demo data…");
  await prisma.user.updateMany({ where: { tenantId: tenant.id }, data: { orgUnitId: null } });
  await prisma.eventRegistration.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.cmeEvent.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.detailingSession.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.detailingAsset.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.incentivePayout.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.incentiveScheme.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.doctorCallCadence.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.coveragePlan.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.tourPlanDay.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.tourPlan.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.orgUnit.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.dailyTrail.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.repCurrentLocation.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.locationTrail.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.mobileLocation.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.repLocationStats.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.selfieVerification.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.visitIntegrity.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.unlockRequest.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.strike.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.caseSequence.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.user.updateMany({ where: { tenantId: tenant.id }, data: { accountStatus: "ACTIVE", lockedAt: null, lockReason: undefined, currentCaseId: null } });
  await prisma.prescriptionIntent.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.rcpaEntry.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.sample.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.sampleAllocation.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.doctorRelationshipScore.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.churnPrediction.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.visitPrediction.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.repTarget.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.expense.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.dcr.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.doctorInventoryTxn.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.doctorInventoryBalance.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.visit.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.routeWaypoint.deleteMany({ where: { route: { tenantId: tenant.id } } });
  await prisma.route.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.badge.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.alert.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.aiInsight.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.secondaryOrderItem.deleteMany({ where: { order: { tenantId: tenant.id } } });
  await prisma.secondaryOrder.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.orderItem.deleteMany({ where: { order: { tenantId: tenant.id } } });
  await prisma.order.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.chemistInventory.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.stockistInventory.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.chemist.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.stockist.deleteMany({ where: { tenantId: tenant.id } });
  // Sample stock and plans point at batches and products without cascading.
  await prisma.samplePlan.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.inventoryException.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.inventoryBatchMovement.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.sampleStockTxn.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.territorySampleStock.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.orderAllocation.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.productBatch.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.salesScheme.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.product.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.principal.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.doctor.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.repTerritoryAssignment.deleteMany({ where: { tenantId: tenant.id } });
  await prisma.territory.deleteMany({ where: { tenantId: tenant.id } });

  const hash = await bcrypt.hash(password, 12);

  /* ── the manager and the field reps ── */
  const manager = await prisma.user.upsert({
    where: { email: people.manager.email },
    update: {},
    create: { tenantId: tenant.id, email: people.manager.email, name: people.manager.name, passwordHash: hash, role: Role.manager },
  });
  const mrs: User[] = [];
  for (const m of people.reps) {
    mrs.push(await prisma.user.upsert({
      where: { email: m.email }, update: {},
      create: { tenantId: tenant.id, email: m.email, name: m.name, passwordHash: hash, role: Role.mr, managerId: manager.id },
    }));
  }

  /* ─── TERRITORIES ─────────────────────────────────────────────────────── */
  console.log("[demo] territories…");
  const territories = await Promise.all(
    TERRITORIES.map((t) => prisma.territory.create({ data: { tenantId: tenant.id, ...t, managerId: manager.id } })),
  );
  const terrByCity = new Map([
    ["Bangalore", territories.slice(0, 2)],
    ["Chennai",   territories.slice(2, 4)],
  ]);
  // A client's Headquarter: the territory whose box holds it, else the first
  // in its city. Without one, reps (who see only their own) see no clients.
  const territoryAt = (city: string, lat: number, lng: number) => {
    const inCity = terrByCity.get(city) ?? territories;
    const hit = inCity.find((t) => lat >= (t.latMin ?? Infinity) && lat < (t.latMax ?? -Infinity) && lng >= (t.lngMin ?? Infinity) && lng < (t.lngMax ?? -Infinity));
    const t = hit ?? inCity[0]!;
    return { territoryId: t.id, territory: t.name };
  };

  // assign MRs to territories
  for (let i = 0; i < mrs.length; i++) {
    const city = i < 2 ? "Bangalore" : "Chennai";
    const terr = (terrByCity.get(city) ?? territories)[i % 2]!;
    await prisma.user.update({ where: { id: mrs[i]!.id }, data: { territoryId: terr.id } });
    await prisma.repTerritoryAssignment.create({
      data: { tenantId: tenant.id, repId: mrs[i]!.id, territoryId: terr.id, isPrimary: true },
    });
    // Demo visits use doctors across the city, so each rep covers the whole city.
    for (const other of (terrByCity.get(city) ?? []).filter((t) => t.id !== terr.id)) {
      await prisma.repTerritoryAssignment.create({
        data: { tenantId: tenant.id, repId: mrs[i]!.id, territoryId: other.id, isPrimary: false },
      });
    }
  }

  /* ─── PRINCIPALS ──────────────────────────────────────────────────────── */
  console.log("[demo] principals…");
  console.log("[demo] org hierarchy...");
  // The head office is the root the whole tree hangs from. Without it a tenant
  // with two zones has two disconnected trees and no unit that answers for the
  // company as a whole.
  const headOffice = await prisma.orgUnit.create({
    data: { tenantId: tenant.id, name: tenant.name, type: OrgUnitType.hq, headUserId: manager.id },
  });
  const southZone = await prisma.orgUnit.create({
    data: { tenantId: tenant.id, name: "South Zone", type: OrgUnitType.zone, parentId: headOffice.id, headUserId: manager.id },
  });
  const bangaloreRegion = await prisma.orgUnit.create({
    data: { tenantId: tenant.id, name: "Bangalore Region", type: OrgUnitType.region, parentId: southZone.id, headUserId: manager.id },
  });
  const chennaiRegion = await prisma.orgUnit.create({
    data: { tenantId: tenant.id, name: "Chennai Region", type: OrgUnitType.region, parentId: southZone.id, headUserId: manager.id },
  });
  const orgAreas = await Promise.all(
    territories.map((t, i) =>
      prisma.orgUnit.create({
        data: {
          tenantId: tenant.id,
          name: `${t.name} Area`,
          type: OrgUnitType.area,
          parentId: t.city === "Bangalore" ? bangaloreRegion.id : chennaiRegion.id,
          headUserId: mrs[i % mrs.length]!.id,
        },
      }),
    ),
  );
  // Hang each territory off the area that was created from it.
  //
  // The areas above are built by mapping over `territories`, one apiece and in
  // the same order, and named after them -- and then, until now, nothing wrote
  // the link back. Demo data therefore shipped with every `Territory.orgUnitId`
  // null, which is invisible on both org screens and silently empties every
  // org-unit-scoped report for a zone or region head.
  await Promise.all(
    territories.map((t, i) =>
      prisma.territory.update({ where: { id: t.id }, data: { orgUnitId: orgAreas[i]!.id } }),
    ),
  );

  for (let i = 0; i < mrs.length; i++) {
    await prisma.user.update({ where: { id: mrs[i]!.id }, data: { orgUnitId: orgAreas[i % orgAreas.length]!.id } });
  }

  const principalDefs = [
    { name: "Apex Cardio Division",  primaryColor: "#e03131" },
    { name: "Apex Neuro Division",   primaryColor: "#1971c2" },
    { name: "Apex Metabolics",       primaryColor: "#2f9e44" },
  ];
  const principals = await Promise.all(
    principalDefs.map((p) => prisma.principal.create({ data: { tenantId: tenant.id, ...p } })),
  );

  /* ─── PRODUCTS ────────────────────────────────────────────────────────── */
  console.log("[demo] products…");
  const productDefs = [
    { name: "HeartGuard Plus", category: "Cardiology",  mrp: 245, pts: 196, ptr: 220, reorderThreshold: 50, hsnCode: "3004", gstPercent: 12, packSize: 10, principalIdx: 0 },
    { name: "CardioMax",       category: "Cardiology",  mrp: 280, pts: 224, ptr: 252, reorderThreshold: 40, hsnCode: "3004", gstPercent: 12, packSize: 10, principalIdx: 0 },
    { name: "OmegaShield",     category: "Cardiology",  mrp: 165, pts: 132, ptr: 148, reorderThreshold: 80, hsnCode: "3004", gstPercent: 12, packSize: 30, principalIdx: 0 },
    { name: "GlucoBalance",    category: "Diabetes",    mrp: 180, pts: 144, ptr: 162, reorderThreshold: 60, hsnCode: "3004", gstPercent: 12, packSize: 15, principalIdx: 2 },
    { name: "DiabeFix",        category: "Diabetes",    mrp: 195, pts: 156, ptr: 175, reorderThreshold: 55, hsnCode: "3004", gstPercent: 12, packSize: 15, principalIdx: 2 },
    { name: "NeuroCare",       category: "Neurology",   mrp: 320, pts: 256, ptr: 288, reorderThreshold: 40, hsnCode: "3004", gstPercent: 12, packSize: 10, principalIdx: 1 },
    { name: "NeuroBoost",      category: "Neurology",   mrp: 295, pts: 236, ptr: 265, reorderThreshold: 35, hsnCode: "3004", gstPercent: 12, packSize: 10, principalIdx: 1 },
    { name: "PulmoClear",      category: "Pulmonology", mrp: 210, pts: 168, ptr: 189, reorderThreshold: 45, hsnCode: "3004", gstPercent: 12, packSize: 10, principalIdx: 1 },
  ];
  const products = await Promise.all(
    productDefs.map((p, index) =>
      prisma.product.create({
        data: {
          tenantId: tenant.id,
          principalId: principals[p.principalIdx]!.id,
          name: p.name, category: p.category,
          mrp: p.mrp, pts: p.pts, ptr: p.ptr,
          reorderThreshold: p.reorderThreshold,
          stock: int(p.reorderThreshold + 50, p.reorderThreshold + 500),
          hsnCode: p.hsnCode, gstPercent: p.gstPercent, packSize: p.packSize,
          // Units as the product screen saves them: stock and samples count
          // strips, each holding packSize tablets. Without them every picker
          // says "Unit setup needed".
          quantityUnit: "strip", quantityUnitSingular: "strip", quantityUnitPlural: "strips",
          contentQuantity: p.packSize, contentUnit: "tablet", productForm: "tablet",
          unitVersion: 1, wholePackSampling: true,
          // The first products are handed out as free samples too.
          sampleEnabled: index < DEMO_SAMPLE_PRODUCTS,
        },
      }),
    ),
  );

  /* ─── PRODUCT BATCHES ─────────────────────────────────────────────────── */
  console.log("[demo] batches…");
  const batches = await Promise.all(
    products.flatMap((product) => [
      prisma.productBatch.create({
        data: {
          tenantId: tenant.id, productId: product.id,
          batchNo: `BT${int(1000, 9999)}`,
          manufacturedDate: daysAgo(180),
          expiryDate: new Date(Date.now() + 365 * 2 * 86_400_000),
          quantity: int(200, 500), availableQty: int(100, 300),
          status: BatchStatus.active,
        },
      }),
      prisma.productBatch.create({
        data: {
          tenantId: tenant.id, productId: product.id,
          batchNo: `BT${int(1000, 9999)}`,
          manufacturedDate: daysAgo(90),
          expiryDate: new Date(Date.now() + 365 * 86_400_000),
          quantity: int(300, 600), availableQty: int(200, 400),
          status: BatchStatus.active,
        },
      }),
    ]),
  );

  /* ─── FREE-SAMPLE STOCK ───────────────────────────────────────────────── */
  // Samples screens and tour-plan sample planning read the Headquarter shelf,
  // which is filled only by a transfer from free-sample batches. Without this the
  // demo showed no sample stock anywhere (2026-12-09). Fixed numbers, so the
  // seeded random data after this point is unchanged.
  console.log("[demo] free-sample stock…");
  const sampleProducts = products.slice(0, DEMO_SAMPLE_PRODUCTS);
  for (const [index, product] of sampleProducts.entries()) {
    for (const [lot, months, units] of [["A", 10, 600], ["B", 20, 400]] as const) {
      await prisma.productBatch.create({
        data: {
          tenantId: tenant.id, productId: product.id, stockClass: "free_sample",
          batchNo: `FS${index + 1}${lot}`,
          manufacturedDate: daysAgo(60),
          expiryDate: new Date(Date.now() + months * 30 * 86_400_000),
          quantity: units, availableQty: units,
          status: BatchStatus.active,
        },
      });
    }
  }
  // Through the same service as Samples > Transfer, so the ledger and batch
  // movements match the shelf.
  for (const territory of territories) {
    for (const product of sampleProducts) {
      const moved = await transferToTerritory({
        tenantId: tenant.id, territoryId: territory.id, productId: product.id,
        quantity: DEMO_SHELF_UNITS, note: "Opening demo stock",
        actor: { userId: manager.id, role: Role.manager },
      });
      if (!moved.ok) throw new Error(`Demo sample transfer failed for ${product.name}: only ${moved.available} available.`);
    }
  }

  /* ─── SALES SCHEME ────────────────────────────────────────────────────── */
  console.log("[demo] schemes…");
  const scheme = await prisma.salesScheme.create({
    data: {
      tenantId: tenant.id, principalId: principals[0]!.id,
      name: "Q3 Cardio Promo — Buy 10 Get 1 Free",
      type: SchemeType.free_goods,
      appliesTo: "secondary",
      startDate: daysAgo(30), endDate: new Date(Date.now() + 60 * 86_400_000),
      isActive: true,
      conditions: { minQty: 10, product: "HeartGuard Plus" },
      benefits: { freeQty: 1, freeProduct: "HeartGuard Plus" },
    },
  });

  /* ─── DOCTORS ─────────────────────────────────────────────────────────── */
  console.log("[demo] doctors (25)…");
  await prisma.salesScheme.create({
    data: {
      tenantId: tenant.id,
      principalId: principals[2]!.id,
      name: "Diabetes Starter 8% Flat Discount",
      type: SchemeType.flat_discount,
      appliesTo: "secondary",
      startDate: daysAgo(15),
      endDate: new Date(Date.now() + 45 * 86_400_000),
      isActive: true,
      conditions: { minValue: 5000 },
      benefits: { discountPct: 8 },
      applicableTo: "chemist_tier_a",
      products: { connect: products.slice(3, 5).map((p) => ({ id: p.id })) },
    },
  });
  await prisma.salesScheme.create({
    data: {
      tenantId: tenant.id,
      principalId: principals[1]!.id,
      name: "NeuroCare Value Slab",
      type: SchemeType.value_slab,
      appliesTo: "both",
      startDate: daysAgo(5),
      endDate: new Date(Date.now() + 75 * 86_400_000),
      isActive: true,
      conditions: { slabs: [{ minValue: 15000, bonusValue: 500 }, { minValue: 30000, bonusValue: 1400 }] },
      benefits: { bonusValue: 1400 },
      products: { connect: products.slice(5, 7).map((p) => ({ id: p.id })) },
    },
  });
  await prisma.salesScheme.create({
    data: {
      tenantId: tenant.id,
      name: "Expired Monsoon Combo",
      type: SchemeType.combo,
      appliesTo: "secondary",
      startDate: daysAgo(90),
      endDate: daysAgo(10),
      isActive: false,
      conditions: { minQty: 20, combo: ["CardioMax", "OmegaShield"] },
      benefits: { discountPct: 5, freeQty: 2 },
      products: { connect: products.slice(1, 3).map((p) => ({ id: p.id })) },
    },
  });

  const doctors = await Promise.all(
    Array.from({ length: 25 }, (_, i) => {
      const clinic = CLINICS[i % CLINICS.length]!;
      return prisma.doctor.create({
        data: {
          tenantId: tenant.id,
          name: `${DOCTOR_FIRST[i % DOCTOR_FIRST.length]!} ${pick(DOCTOR_LAST)}`,
          specialty: pick(SPECIALTIES),
          hospital: pick(HOSPITALS),
          address: clinic.address,
          city: clinic.city,
          phone: `+91-9${int(100000000, 999999999)}`,
          tier: pick(TIERS),
          latitude: jitter(clinic.lat, 0.005),
          longitude: jitter(clinic.lng, 0.005),
          ...territoryAt(clinic.city, clinic.lat, clinic.lng),
        },
      });
    }),
  );

  /* ─── STOCKISTS ───────────────────────────────────────────────────────── */
  console.log("[demo] stockists…");
  const stockistDefs = [
    { name: "Sri Balaji Medical",  city: "Bangalore", address: "Rajajinagar Main Rd", lat: 12.994, lng: 77.555 },
    { name: "Chennai Med Supplies",city: "Chennai",   address: "T Nagar Ring Rd",     lat: 13.040, lng: 80.234 },
    { name: "MedPlus Wholesale",   city: "Bangalore", address: "Koramangala BDA",     lat: 12.935, lng: 77.624 },
    { name: "Apollo Distributor",  city: "Chennai",   address: "Anna Nagar West",     lat: 13.085, lng: 80.210 },
  ];
  const stockists = await Promise.all(
    stockistDefs.map((s) =>
      prisma.stockist.create({
        data: {
          tenantId: tenant.id,
          name: s.name, city: s.city, address: s.address,
          contactName: "Sales Manager",
          phone: `+91-8${int(100000000, 999999999)}`,
          gstNo: `29AABCT${int(1000, 9999)}Q${int(1, 9)}Z${int(1, 9)}`,
          creditLimit: int(200000, 1000000),
          creditDays: 30,
          outstandingBalance: int(10000, 150000),
          latitude: s.lat, longitude: s.lng,
          ...territoryAt(s.city, s.lat, s.lng),
        },
      }),
    ),
  );

  // Stockist inventory
  for (const stockist of stockists) {
    for (const product of products) {
      const batch = batches[products.indexOf(product) * 2]!;
      await prisma.stockistInventory.upsert({
        where: { stockistId_productId_batchId: { stockistId: stockist.id, productId: product.id, batchId: batch.id } },
        update: { quantity: int(50, 300) },
        create: { tenantId: tenant.id, stockistId: stockist.id, productId: product.id, batchId: batch.id, quantity: int(50, 300) },
      });
    }
  }

  /* ─── CHEMISTS ────────────────────────────────────────────────────────── */
  console.log("[demo] chemists…");
  const chemistDefs = [
    { name: "Indiranagar Medical", city: "Bangalore", address: "100ft Rd",          stockistIdx: 0, lat: 12.971, lng: 77.641 },
    { name: "Koramangala Pharma",  city: "Bangalore", address: "5th Block 8th Cross", stockistIdx: 0, lat: 12.934, lng: 77.622 },
    { name: "Whitefield Medicals", city: "Bangalore", address: "Near SAP Labs",     stockistIdx: 2, lat: 12.967, lng: 77.750 },
    { name: "HSR Medical Store",   city: "Bangalore", address: "27th Main",         stockistIdx: 2, lat: 12.910, lng: 77.648 },
    { name: "T Nagar Drugs",       city: "Chennai",   address: "Pondy Bazaar",      stockistIdx: 1, lat: 13.040, lng: 80.233 },
    { name: "Adyar MedPlus",       city: "Chennai",   address: "LB Rd",             stockistIdx: 1, lat: 12.999, lng: 80.255 },
    { name: "Anna Nagar Chemist",  city: "Chennai",   address: "2nd Ave",           stockistIdx: 3, lat: 13.084, lng: 80.209 },
    { name: "Velachery Pharma",    city: "Chennai",   address: "100ft Rd",          stockistIdx: 3, lat: 12.980, lng: 80.218 },
  ];
  const chemists = await Promise.all(
    chemistDefs.map((c) =>
      prisma.chemist.create({
        data: {
          tenantId: tenant.id,
          stockistId: stockists[c.stockistIdx]!.id,
          name: c.name, city: c.city, address: c.address,
          phone: `+91-7${int(100000000, 999999999)}`,
          tier: pick([ChemistTier.A, ChemistTier.B, ChemistTier.C]),
          creditLimit: int(20000, 100000),
          latitude: c.lat, longitude: c.lng,
          ...territoryAt(c.city, c.lat, c.lng),
        },
      }),
    ),
  );

  // Chemist inventory
  for (const chemist of chemists) {
    for (const product of products.slice(0, 4)) {
      await prisma.chemistInventory.upsert({
        where: { chemistId_productId: { chemistId: chemist.id, productId: product.id } },
        update: { quantity: int(10, 80) },
        create: { tenantId: tenant.id, chemistId: chemist.id, productId: product.id, quantity: int(10, 80) },
      });
    }
  }

  /* ─── ROUTES ──────────────────────────────────────────────────────────── */
  console.log("[demo] routes…");
  const routes = await Promise.all(
    mrs.flatMap((mr, mi) =>
      Array.from({ length: 5 }, (_, di) => {
        const date = daysAgo(di * 2);
        return prisma.route.create({
          data: {
            tenantId: tenant.id, mrId: mr.id, date,
            status: di === 0 ? "planned" : "completed",
            estimatedKm: int(20, 80),
          },
        });
      }),
    ),
  );

  // Route waypoints
  for (let ri = 0; ri < routes.length; ri++) {
    const route = routes[ri]!;
    const routeDoctors = doctors.slice((ri * 3) % doctors.length, (ri * 3) % doctors.length + 4);
    await Promise.all(
      routeDoctors.map((doctor, order) =>
        prisma.routeWaypoint.create({
          data: { routeId: route.id, doctorId: doctor.id, order, visited: route.status === "completed" },
        }),
      ),
    );
  }

  /* ─── VISITS (60) ─────────────────────────────────────────────────────── */
  console.log("[demo] visits (60)…");
  console.log("[demo] tour plans + coverage...");
  for (let mi = 0; mi < mrs.length; mi++) {
    const mr = mrs[mi]!;
    await prisma.coveragePlan.upsert({
      where: { repId: mr.id },
      update: {
        tierAFreq: mi % 2 === 0 ? 3 : 2,
        tierBFreq: 2,
        tierCFreq: 1,
        coverageTargetPct: mi % 2 === 0 ? 88 : 80,
      },
      create: {
        tenantId: tenant.id,
        repId: mr.id,
        tierAFreq: mi % 2 === 0 ? 3 : 2,
        tierBFreq: 2,
        tierCFreq: 1,
        coverageTargetPct: mi % 2 === 0 ? 88 : 80,
      },
    });

    // A rep's plan uses only their own Headquarters and the clients in them:
    // the server checks every day on each save, so a plan reaching outside
    // could never be revised. This month has a day for every date (today is
    // always covered), last month the first eight.
    const repCity = mi < 2 ? "Bangalore" : "Chennai";
    const own = terrByCity.get(repCity) ?? territories;
    const repTerritories = [own[mi % own.length]!, ...own.filter((_, k) => k !== mi % own.length)];
    const ist = new Date(Date.now() + 5.5 * 3_600_000);
    for (const [offset, status] of [
      [0, TourPlanStatus.submitted],
      [-1, TourPlanStatus.approved],
    ] as const) {
      const first = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + offset, 1));
      const planMonth = first.toISOString().slice(0, 7);
      const dayCount = offset === 0 ? new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate() : 8;
      const plan = await prisma.tourPlan.upsert({
        where: { repId_month: { repId: mr.id, month: planMonth } },
        update: {
          status,
          approverId: status === TourPlanStatus.approved ? manager.id : null,
          approverComment: status === TourPlanStatus.approved ? "Approved for demo coverage rhythm." : null,
          submittedAt: daysAgo(status === TourPlanStatus.approved ? 18 : 1),
          approvedAt: status === TourPlanStatus.approved ? daysAgo(16) : null,
        },
        create: {
          tenantId: tenant.id,
          repId: mr.id,
          month: planMonth,
          status,
          approverId: status === TourPlanStatus.approved ? manager.id : null,
          approverComment: status === TourPlanStatus.approved ? "Approved for demo coverage rhythm." : null,
          submittedAt: daysAgo(status === TourPlanStatus.approved ? 18 : 1),
          approvedAt: status === TourPlanStatus.approved ? daysAgo(16) : null,
        },
      });

      for (let d = 1; d <= dayCount; d++) {
        const territory = repTerritories[d % repTerritories.length]!;
        const docsHere = doctors.filter((doc) => doc.territoryId === territory.id);
        const chemsHere = chemists.filter((chemist) => chemist.territoryId === territory.id);
        const docStart = docsHere.length ? (mi * 4 + d) % docsHere.length : 0;
        const chemStart = chemsHere.length ? d % chemsHere.length : 0;
        await prisma.tourPlanDay.create({
          data: {
            tenantId: tenant.id,
            tourPlanId: plan.id,
            date: new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), d)),
            workType: d % 7 === 0 ? WorkType.office : WorkType.field,
            territoryId: territory.id,
            doctorIds: [...docsHere, ...docsHere].slice(docStart, docStart + Math.min(3, docsHere.length)).map((doc) => doc.id),
            chemistIds: [...chemsHere, ...chemsHere].slice(chemStart, chemStart + Math.min(2, chemsHere.length)).map((chemist) => chemist.id),
            jointWithId: d === 3 ? manager.id : null,
            notes: d % 7 === 0 ? "Monthly review and sample reconciliation" : "Planned doctor calls and chemist follow-up",
          },
        });
      }

      // The first rep's plan for this month is approved the way a manager
      // approves one, so its signed snapshot matches what Start day reads.
      if (offset === 0) {
        await prisma.tourPlan.update({ where: { id: plan.id }, data: { currentApproverId: manager.id } });
        if (mi === 0) {
          const pending = await prisma.tourPlan.findUniqueOrThrow({ where: { id: plan.id } });
          await transitionTourPlan({
            actor: { tenantId: tenant.id, sub: manager.id, role: Role.manager },
            expected: pending, action: "approve",
            data: { status: TourPlanStatus.approved, currentApproverId: null, approvedAt: daysAgo(1), approverId: manager.id, approverComment: "Approved for demo coverage rhythm." },
          });
        }
      }
    }
  }

  const now = Date.now();
  const visits = await Promise.all(
    Array.from({ length: 60 }, (_, i) => {
      const mr = mrs[i % mrs.length]!;
      const doctor = doctors[i % doctors.length]!;
      const clinic = CLINICS.find((c) => c.city === doctor.city) ?? CLINICS[0]!;
      const dAgo = int(0, 29);
      const scheduledAt = new Date(now - dAgo * 86_400_000 - int(0, 8) * 3_600_000);
      const completed = dAgo > 0 || rand() > 0.4;
      const missed    = !completed && rand() > 0.7;
      const status = completed ? VisitStatus.completed : missed ? VisitStatus.missed : VisitStatus.planned;
      const missedReasons = [MissedReason.doctor_unavailable, MissedReason.clinic_closed, MissedReason.rescheduled, MissedReason.other] as const;
      return prisma.visit.create({
        data: {
          tenantId: tenant.id,
          doctorId: doctor.id,
          repId: mr.id,
          principalId: principals[i % principals.length]!.id,
          scheduledAt,
          completedAt: completed ? new Date(scheduledAt.getTime() + int(15, 45) * 60_000) : null,
          status,
          missedReason: missed ? pick(missedReasons) : null,
          notes: completed ? pick(VISIT_NOTES) : null,
          feedbackScore: completed ? int(3, 5) : null,
          latitude: completed ? jitter(clinic.lat, 0.003) : null,
          longitude: completed ? jitter(clinic.lng, 0.003) : null,
        },
      });
    }),
  );
  const completedVisits = visits.filter((v) => v.status === VisitStatus.completed);
  const curMonth = monthKey();
  const prevMonth = monthKey(new Date(Date.now() - 31 * 86_400_000));

  /* ─── LOCATION TRAIL (per completed visit) ────────────────────────────── */
  console.log("[demo] location trails…");
  for (const visit of completedVisits.slice(0, 40)) {
    const clinic = CLINICS.find((c) => {
      const doctor = doctors.find((d) => d.id === visit.doctorId);
      return c.city === doctor?.city;
    }) ?? CLINICS[0]!;
    const sessionId = `sess_${visit.id.slice(0, 8)}`;
    const startTs   = visit.scheduledAt.getTime();
    const points    = int(6, 12);
    for (let p = 0; p < points; p++) {
      const ts = new Date(startTs + p * int(2, 5) * 60_000);
      await prisma.locationTrail.create({
        data: {
          tenantId: tenant.id,
          mrId: visit.repId,
          visitId: visit.id,
          sessionId,
          lat: jitter(clinic.lat, 0.008),
          lng: jitter(clinic.lng, 0.008),
          accuracy: int(5, 25),
          speed: rand() > 0.4 ? int(0, 40) / 10 : null,
          timestamp: ts,
        },
      });
    }
  }

  /* ─── DAILY TRAILS (past 7 days per MR) ──────────────────────────────── */
  console.log("[demo] daily trails…");
  for (const mr of mrs) {
    const city = mr.territoryId ? (await prisma.territory.findUnique({ where: { id: mr.territoryId! } }))?.city ?? "Bangalore" : "Bangalore";
    const baseLat = city === "Bangalore" ? 12.97 : 13.04;
    const baseLng = city === "Bangalore" ? 77.59 : 80.22;

    for (let d = 0; d < 7; d++) {
      const date = daysAgo(d);
      const pointCount = d === 0 ? int(20, 60) : int(80, 200);
      const trail: [number, number, number, number][] = [];
      let lat = baseLat, lng = baseLng;
      const baseTs = date.setHours(8, 30, 0, 0);
      for (let p = 0; p < pointCount; p++) {
        lat = jitter(lat, 0.002);
        lng = jitter(lng, 0.002);
        const ts = Math.floor(baseTs / 1000) + p * int(120, 300);
        trail.push([lat, lng, ts, int(0, 40)]);
      }
      await prisma.dailyTrail.create({
        data: {
          tenantId: tenant.id, mrId: mr.id,
          date: new Date(date),
          trail,
          distanceKm: int(10, 80),
          activeMin: int(240, 480),
          pointCount,
        },
      });
    }
  }

  /* ─── REP CURRENT LOCATION ────────────────────────────────────────────── */
  console.log("[demo] live locations…");
  for (const mr of mrs) {
    const city = rand() > 0.5 ? "Bangalore" : "Chennai";
    const locData = {
      tenantId: tenant.id,
      lat: jitter(city === "Bangalore" ? 12.97 : 13.04, 0.02),
      lng: jitter(city === "Bangalore" ? 77.59 : 80.22, 0.02),
      accuracy: int(5, 20),
      speed: rand() > 0.5 ? int(0, 60) / 10 : 0,
      heading: rand() * 360,
      battery: int(20, 100),
      lastSeen: hoursAgo(int(0, 2)),
    };
    await prisma.repCurrentLocation.upsert({
      where: { mrId: mr.id },
      update: locData,
      create: { ...locData, mrId: mr.id },
    });
  }

  /* ─── MOBILE LOCATION PINGS ───────────────────────────────────────────── */
  for (const mr of mrs) {
    const city = rand() > 0.5 ? "Bangalore" : "Chennai";
    const baseLat = city === "Bangalore" ? 12.97 : 13.04;
    const baseLng = city === "Bangalore" ? 77.59 : 80.22;
    for (let p = 0; p < 20; p++) {
      await prisma.mobileLocation.create({
        data: {
          tenantId: tenant.id, userId: mr.id,
          lat: jitter(baseLat, 0.01), lng: jitter(baseLng, 0.01),
          accuracy: int(5, 30),
          createdAt: new Date(Date.now() - p * int(5, 15) * 60_000),
        },
      });
    }
  }

  /* ─── VISIT INTEGRITY ─────────────────────────────────────────────────── */
  console.log("[demo] visit integrity…");
  for (let i = 0; i < completedVisits.length; i++) {
    const visit = completedVisits[i]!;
    const fraudScore = i < 5 ? int(60, 90) : i < 15 ? int(20, 55) : int(0, 19);
    const flags: string[] = [];
    if (fraudScore > 60) flags.push("geofence_hard", "poor_accuracy");
    if (fraudScore > 40) flags.push("gps_stale");
    if (fraudScore > 70) flags.push("mock_location", "speed_implausible");
    await prisma.visitIntegrity.create({
      data: {
        tenantId: tenant.id, visitId: visit.id,
        fraudScore, flags,
        rawPayload: { checkinLat: jitter(12.97, 0.02), checkinLng: jitter(77.59, 0.02), durationMin: int(5, 45), source: "seed-demo" },
        clearedBy: i >= 5 && i < 10 ? manager.id : null,
        clearedAt: i >= 5 && i < 10 ? daysAgo(int(1, 5)) : null,
        clearReason: i >= 5 && i < 10 ? "Reviewed with rep and accepted for demo." : null,
      },
    });
  }

  /* ─── REP LOCATION STATS ──────────────────────────────────────────────── */
  for (const mr of mrs) {
    const city = rand() > 0.5 ? "Bangalore" : "Chennai";
    await prisma.repLocationStats.upsert({
      where: { tenantId_mrId: { tenantId: tenant.id, mrId: mr.id } },
      update: {},
      create: {
        tenantId: tenant.id, mrId: mr.id,
        centroidLat: jitter(city === "Bangalore" ? 12.97 : 13.04, 0.01),
        centroidLng: jitter(city === "Bangalore" ? 77.59 : 80.22, 0.01),
        varianceScore: rand() * 0.8,
        totalVisits: int(20, 60), flaggedVisits: int(0, 5),
      },
    });
  }

  /* ─── SELFIE VERIFICATION ─────────────────────────────────────────────── */
  for (const visit of completedVisits.slice(0, 30)) {
    await prisma.selfieVerification.create({
      data: {
        tenantId: tenant.id, mrId: visit.repId, visitId: visit.id,
        verified: rand() > 0.1, livenessOk: rand() > 0.05,
        faceHash: `hash_${visit.id.slice(0, 12)}`,
        capturedAt: visit.scheduledAt,
        expiresAt: new Date(visit.scheduledAt.getTime() + 90 * 86_400_000),
      },
    });
  }

  /* ─── SAMPLES ─────────────────────────────────────────────────────────── */
  console.log("[demo] samples…");
  for (let i = 0; i < 50; i++) {
    const visit = pick(completedVisits);
    await prisma.sample.create({
      data: { tenantId: tenant.id, visitId: visit.id, productId: pick(products).id, quantity: int(2, 10) },
    });
  }

  /* ─── RCPA ENTRIES ────────────────────────────────────────────────────── */
  console.log("[demo] RCPA…");
  for (const visit of completedVisits.slice(0, 30)) {
    const count = int(1, 3);
    for (let r = 0; r < count; r++) {
      const comp = pick(COMPETITOR_BRANDS);
      await prisma.rcpaEntry.create({
        data: {
          tenantId: tenant.id, visitId: visit.id, doctorId: visit.doctorId!,
          competitorProduct: comp.product,
          brand: comp.brand,
          company: comp.company,
          qtyPerMonth: int(5, 60),
        },
      });
    }
  }

  /* ─── PRESCRIPTION INTENTS ────────────────────────────────────────────── */
  console.log("[demo] prescription intents…");
  const intents = ["YES", "MAYBE", "NO"] as const;
  const confidences = ["HIGH", "MEDIUM", "LOW"] as const;
  for (const visit of completedVisits.slice(0, 35)) {
    await prisma.prescriptionIntent.create({
      data: {
        tenantId: tenant.id, visitId: visit.id, productId: pick(products).id,
        intent: pick(intents), confidence: pick(confidences),
        followUpDate: rand() > 0.5 ? new Date(Date.now() + int(7, 30) * 86_400_000) : null,
        confirmed: rand() > 0.6,
      },
    });
  }

  /* ─── DCRs ────────────────────────────────────────────────────────────── */
  console.log("[demo] DCRs…");
  console.log("[demo] e-detailing...");
  // Real small files, so the library opens and the app's offline download works.
  const demoFile = async (name: string, body: Buffer, contentType: string) => {
    const key = `detailing/${tenant.id}/demo-${name}`;
    await uploadFile({ key, body, contentType });
    return key;
  };
  const files = {
    heartguard: await demoFile("heartguard-evidence.pdf", demoDeckPdf("HeartGuard Plus: evidence summary", [
      "Once-daily dosing for hypertension", "Outcome data from published studies", "Dosing and titration guide", "Safety profile and contraindications",
    ]), "application/pdf"),
    glucobalance: await demoFile("glucobalance-visual.png", await demoSlidePng("GlucoBalance: patient starter", [
      "Take with the first meal of the day", "Check blood sugar as advised", "Review with your doctor after 4 weeks",
    ]), "image/png"),
    neurocare: await demoFile("neurocare-moa.pdf", demoDeckPdf("NeuroCare: how it works", [
      "Mechanism of action in brief", "Who it is for", "Common questions from doctors",
    ]), "application/pdf"),
  };
  const detailingAssets = await Promise.all([
    prisma.detailingAsset.create({
      data: {
        tenantId: tenant.id,
        title: "HeartGuard Plus Evidence Deck",
        type: DetailingAssetType.deck,
        principalId: principals[0]!.id,
        productId: products[0]!.id,
        s3Key: files.heartguard,
        version: 2,
      },
    }),
    prisma.detailingAsset.create({
      data: {
        tenantId: tenant.id,
        title: "GlucoBalance Patient Starter Visual",
        type: DetailingAssetType.image,
        principalId: principals[2]!.id,
        productId: products[3]!.id,
        s3Key: files.glucobalance,
      },
    }),
    prisma.detailingAsset.create({
      data: {
        tenantId: tenant.id,
        title: "NeuroCare MOA Explainer",
        type: DetailingAssetType.deck,
        principalId: principals[1]!.id,
        productId: products[5]!.id,
        s3Key: files.neurocare,
      },
    }),
  ]);
  for (let i = 0; i < 28; i++) {
    const visit = completedVisits[i % completedVisits.length]!;
    await prisma.detailingSession.create({
      data: {
        tenantId: tenant.id,
        assetId: detailingAssets[i % detailingAssets.length]!.id,
        doctorId: visit.doctorId,
        repId: visit.repId,
        visitId: visit.id,
        secondsViewed: int(45, 420),
        slidesViewed: int(3, 18),
        reaction: pick(["interested", "asked for data", "sample requested", "follow-up needed"]),
        signatureKey: i % 4 === 0 ? `demo/signatures/${visit.id}.png` : null,
      },
    });
  }

  console.log("[demo] events...");
  const eventDefs = [
    { title: "Cardio Excellence CME", type: EventType.cme, startsAt: new Date(Date.now() + 9 * 86_400_000), venue: "Taj MG Road, Bangalore", principalIdx: 0, budget: 125000 },
    { title: "Diabetes Screening Camp", type: EventType.camp, startsAt: new Date(Date.now() + 16 * 86_400_000), venue: "Adyar Community Hall, Chennai", principalIdx: 2, budget: 76000 },
    { title: "RCPA Market Mapping Meet", type: EventType.rcpa_meet, startsAt: daysAgo(12), venue: "Koramangala Medical Association", principalIdx: 1, budget: 42000 },
  ];
  const cmeEvents = await Promise.all(
    eventDefs.map((e, i) =>
      prisma.cmeEvent.create({
        data: {
          tenantId: tenant.id,
          title: e.title,
          type: e.type,
          startsAt: e.startsAt,
          venue: e.venue,
          principalId: principals[e.principalIdx]!.id,
          budget: e.budget,
          organizerId: i === 1 ? manager.id : mrs[i % mrs.length]!.id,
        },
      }),
    ),
  );
  for (let i = 0; i < cmeEvents.length; i++) {
    const event = cmeEvents[i]!;
    for (const doctor of doctors.slice(i * 6, i * 6 + 8)) {
      await prisma.eventRegistration.create({
        data: {
          tenantId: tenant.id,
          eventId: event.id,
          doctorId: doctor.id,
          repId: mrs[i % mrs.length]!.id,
          status: event.startsAt < new Date()
            ? pick([EventRegStatus.attended, EventRegStatus.attended, EventRegStatus.no_show])
            : pick([EventRegStatus.invited, EventRegStatus.confirmed]),
          feedback: event.startsAt < new Date() ? "Useful discussion and follow-up list captured." : null,
        },
      });
    }
  }

  // One report per rep per day: the database refuses a second one.
  const reported = new Set<string>();
  for (let i = 0; i < Math.min(completedVisits.length, 40); i++) {
    const visit = completedVisits[i]!;
    const day = `${visit.repId}:${visit.scheduledAt.toISOString().slice(0, 10)}`;
    if (reported.has(day)) continue;
    reported.add(day);
    const status = i < 15 ? DcrStatus.approved : i < 30 ? DcrStatus.submitted : DcrStatus.rejected;
    await prisma.dcr.create({
      data: {
        tenantId: tenant.id, repId: visit.repId, visitId: visit.id,
        date: visit.scheduledAt, visitsCount: 1, status,
        approverComment: status !== DcrStatus.submitted ? (status === DcrStatus.approved ? "Approved." : "Needs more detail.") : null,
        approvedById: status !== DcrStatus.submitted ? manager.id : null,
        approvedAt: status !== DcrStatus.submitted ? new Date(visit.scheduledAt.getTime() + 3_600_000) : null,
      },
    });
  }

  /* ─── EXPENSES ────────────────────────────────────────────────────────── */
  console.log("[demo] expenses…");
  const expCats = ["travel", "food", "lodging", "entertainment", "communication"] as const;
  for (let i = 0; i < 40; i++) {
    const visit = pick(completedVisits);
    const cat   = pick(expCats);
    const amount = cat === "lodging" ? int(800, 3500) : cat === "travel" ? int(150, 1200) : cat === "entertainment" ? int(500, 2000) : int(80, 600);
    const status = i < 20 ? ExpenseStatus.approved : i < 35 ? ExpenseStatus.pending : ExpenseStatus.rejected;
    await prisma.expense.create({
      data: {
        tenantId: tenant.id, repId: visit.repId, visitId: visit.id, category: cat,
        amount, date: visit.scheduledAt, status,
        // A pending claim waits on the rep's manager, as a real submit does;
        // without this it sits in nobody's "To review" queue.
        currentApproverId: status === ExpenseStatus.pending ? manager.id : null,
        approvedById: status === ExpenseStatus.approved ? manager.id : null,
        notes: `${cat[0]!.toUpperCase() + cat.slice(1)} during doctor visit`,
      },
    });
  }

  /* ─── SAMPLE ALLOCATIONS ──────────────────────────────────────────────── */
  console.log("[demo] sample allocations…");
  for (const mr of mrs) {
    for (const doctor of doctors.slice(0, 8)) {
      for (const product of products.slice(0, 3)) {
        for (const month of [curMonth, prevMonth]) {
          await prisma.sampleAllocation.create({
            data: {
              tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id,
              month, productId: product.id,
              allocatedUnits: int(10, 30), usedUnits: int(0, 10),
            },
          }).catch(() => {}); // ignore unique conflicts on re-run
        }
      }
    }
  }

  /* ─── REP TARGETS ─────────────────────────────────────────────────────── */
  console.log("[demo] targets…");
  for (const mr of mrs) {
    for (const month of [curMonth, prevMonth]) {
      await prisma.repTarget.upsert({
        where: { tenantId_mrId_month: { tenantId: tenant.id, mrId: mr.id, month } },
        update: {},
        create: {
          tenantId: tenant.id, mrId: mr.id, month,
          visitTarget: int(80, 120), tierATarget: int(20, 40),
          dcrTarget: int(70, 100), expenseBudget: int(5000, 15000),
          setBy: manager.id,
        },
      });
    }
  }

  /* ─── DOCTOR RELATIONSHIP SCORES ─────────────────────────────────────── */
  console.log("[demo] relationship scores…");
  for (const mr of mrs) {
    for (const doctor of doctors.slice(0, 12)) {
      const score = int(20, 100);
      await prisma.doctorRelationshipScore.upsert({
        where: { tenantId_mrId_doctorId: { tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id } },
        update: {},
        create: {
          tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id,
          score, band: score >= 70 ? "STRONG" : score >= 40 ? "MODERATE" : "WEAK",
          breakdown: { visits: int(5, 30), dcrAccuracy: rand(), responsiveness: rand() },
        },
      });
    }
  }

  /* ─── CHURN PREDICTIONS ───────────────────────────────────────────────── */
  console.log("[demo] churn predictions…");
  for (const mr of mrs) {
    for (const doctor of doctors.slice(0, 10)) {
      const score = int(10, 100);
      await prisma.churnPrediction.upsert({
        where: { tenantId_mrId_doctorId: { tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id } },
        update: {},
        create: {
          tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id,
          band: score >= 70 ? "HIGH" : score >= 40 ? "MEDIUM" : "LOW",
          score,
          signals: { visitGap: int(0, 30), dcrDropOff: rand() > 0.5, prescriptionDown: rand() > 0.6 },
        },
      });
    }
  }

  /* ─── VISIT PREDICTIONS ───────────────────────────────────────────────── */
  console.log("[demo] visit predictions…");
  const week = weekOf();
  for (const mr of mrs) {
    for (const doctor of doctors.slice(0, 8)) {
      await prisma.visitPrediction.upsert({
        where: { tenantId_mrId_doctorId_weekOf: { tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id, weekOf: week } },
        update: {},
        create: {
          tenantId: tenant.id, mrId: mr.id, doctorId: doctor.id,
          score: int(40, 95), weekOf: week,
          reason: pick(["High prescriber this quarter", "Competitor sampling last week", "3 weeks since last visit", "Upcoming CME attendance"]),
          bestTime: pick(["10:00 AM", "11:30 AM", "2:00 PM", "4:30 PM"]),
        },
      });
    }
  }

  /* ─── PRIMARY ORDERS ──────────────────────────────────────────────────── */
  console.log("[demo] primary orders…");
  for (let i = 0; i < 12; i++) {
    const mr = mrs[i % mrs.length]!;
    const stockist = stockists[i % stockists.length]!;
    const status = i < 4 ? OrderStatus.delivered : i < 8 ? OrderStatus.confirmed : OrderStatus.draft;
    const order = await prisma.order.create({
      data: {
        tenantId: tenant.id, stockistId: stockist.id, repId: mr.id,
        orderDate: daysAgo(int(0, 20)), status,
        invoiceNo: status !== OrderStatus.draft ? `INV-${int(10000, 99999)}` : null,
        totalValue: 0,
        paymentMode: status === OrderStatus.delivered ? PaymentMode.upi : null,
      },
    });
    let total = 0;
    for (const product of products.slice(0, int(2, 4))) {
      const qty = int(5, 30);
      const unitPrice = Number(product.pts ?? product.mrp);
      await prisma.orderItem.create({
        data: { orderId: order.id, productId: product.id, quantity: qty, unitPrice, discount: 0, gstPercent: 12 },
      });
      total += qty * unitPrice;
    }
    await prisma.order.update({ where: { id: order.id }, data: { totalValue: total } });
  }

  /* ─── SECONDARY ORDERS ────────────────────────────────────────────────── */
  console.log("[demo] secondary orders…");
  for (let i = 0; i < 16; i++) {
    const mi = i % mrs.length;
    const mr = mrs[mi]!;
    // Only chemists in the rep's own city (their Headquarters), each with the
    // stockist it is supplied by: a rep never books for a client they can't see.
    const mine = chemists.filter((c) => c.city === (mi < 2 ? "Bangalore" : "Chennai"));
    const chemist = mine[Math.floor(i / mrs.length) % mine.length]!;
    const stockist = stockists.find((s) => s.id === chemist.stockistId)!;
    const status = i < 6 ? SecondaryOrderStatus.delivered : i < 12 ? SecondaryOrderStatus.invoiced : SecondaryOrderStatus.draft;
    const secOrder = await prisma.secondaryOrder.create({
      data: {
        tenantId: tenant.id, chemistId: chemist.id, stockistId: stockist.id, repId: mr.id,
        schemeId: i < 4 ? scheme.id : null,
        orderDate: daysAgo(int(0, 15)), status,
        invoiceNo: status !== SecondaryOrderStatus.draft ? `SINV-${int(10000, 99999)}` : null,
        totalValue: 0,
      },
    });
    let total = 0;
    for (const product of products.slice(0, int(2, 3))) {
      const qty = int(3, 20);
      const ptr = Number(product.ptr ?? product.mrp);
      const batch = batches[products.indexOf(product) * 2]!;
      await prisma.secondaryOrderItem.create({
        data: {
          orderId: secOrder.id, productId: product.id, batchId: batch.id,
          quantity: qty, ptr, freeQty: i < 4 ? 1 : 0,
          discount: 0, schemeDiscount: i < 4 ? 5 : 0, gstPercent: 12,
        },
      });
      total += qty * ptr;
    }
    await prisma.secondaryOrder.update({ where: { id: secOrder.id }, data: { totalValue: total } });
  }

  /* ─── BADGES ──────────────────────────────────────────────────────────── */
  console.log("[demo] badges…");
  const badgeTypes = ["top_performer", "streak_7d", "perfect_dcr", "explorer"];
  for (const mr of mrs) {
    await prisma.badge.create({
      data: { tenantId: tenant.id, userId: mr.id, type: pick(badgeTypes), earnedAt: daysAgo(int(0, 14)) },
    });
  }

  /* ─── ALERTS ──────────────────────────────────────────────────────────── */
  console.log("[demo] alerts…");
  const alertDefs = [
    { type: "fraud_flag",    severity: "critical" as const, title: "Visits need a location review", body: "MR Ravi Kumar has 3 GPS anomalies this week." },
    { type: "dcr_overdue",   severity: "warning"  as const, title: "DCR Submission Overdue",       body: "5 DCRs pending approval for more than 48 hours." },
    { type: "target_alert",  severity: "info"     as const, title: "Monthly Target at 68%",        body: "Team is on track — 3 weeks remaining in the month." },
    { type: "stock_low",     severity: "warning"  as const, title: "HeartGuard Plus Low Stock",    body: "Stock at Koramangala area is below reorder threshold." },
    { type: "churn_risk",    severity: "warning"  as const, title: "3 Doctors at Churn Risk",      body: "Dr. Anand Iyer, Dr. Suresh Reddy, Dr. Meera Nair — no visit in 21+ days." },
  ];
  for (const a of alertDefs) {
    await prisma.alert.create({ data: { tenantId: tenant.id, ...a, isRead: rand() > 0.5 } });
  }

  /* ─── AI INSIGHTS ─────────────────────────────────────────────────────── */
  console.log("[demo] AI insights…");
  await prisma.aiInsight.create({
    data: {
      tenantId: tenant.id,
      insights: {
        summary: "Visit compliance is strong at 84%. Focus on Chennai South — it is 12% below target.",
        topPerformer: "Ravi Kumar",
        alerts: ["3 doctors at churn risk in Bangalore East", "HeartGuard stock nearing reorder"],
        recommendation: "Increase visit frequency for Tier A doctors in Chennai South this week.",
      },
    },
  });

  /* ─── DOCTOR INVENTORY ────────────────────────────────────────────────── */
  for (const visit of completedVisits.slice(0, 20)) {
    const product = pick(products);
    const qty = int(2, 8);
    await prisma.doctorInventoryTxn.create({
      data: {
        tenantId: tenant.id, doctorId: visit.doctorId!, productId: product.id,
        repId: visit.repId, visitId: visit.id, type: InventoryTxnType.issue,
        quantity: qty, note: "Sample issued during visit",
      },
    });
    await prisma.doctorInventoryBalance.upsert({
      where: { doctorId_productId: { doctorId: visit.doctorId!, productId: product.id } },
      update: { quantity: { increment: qty } },
      create: { tenantId: tenant.id, doctorId: visit.doctorId!, productId: product.id, quantity: qty },
    });
  }

  /* ─── STRIKES + ACCESS REVIEWS ────────────────────────────────────────── */
  console.log("[demo] strikes + access reviews…");
  const strikeExpiry = new Date(Date.now() + 90 * 86_400_000);

  // Ravi Kumar — 2 active strikes (warning zone, no lock yet)
  await Promise.all([
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[0]!.id,
        reason: "HIGH_INTEGRITY_SCORE", fraudScore: 68,
        visitId: completedVisits[0]?.id,
        expiresAt: strikeExpiry, issuedBy: "system",
        issuedAt: daysAgo(14),
      },
    }),
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[0]!.id,
        reason: "REPEATED_MEDIUM_SCORES", fraudScore: 63,
        visitId: completedVisits[1]?.id,
        expiresAt: strikeExpiry, issuedBy: "system",
        issuedAt: daysAgo(7),
      },
    }),
  ]);

  // Priya Nair — 1 expired strike + closed (unlocked) case
  const pnStrike = await prisma.strike.create({
    data: {
      tenantId: tenant.id, userId: mrs[1]!.id,
      reason: "REPEATED_MEDIUM_SCORES", fraudScore: 55,
      expiresAt: daysAgo(1), isExpired: true, issuedBy: "system",
      issuedAt: daysAgo(100),
    },
  });
  await prisma.unlockRequest.create({
    data: {
      caseId: "PR-2026-000001",
      tenantId: tenant.id, repId: mrs[1]!.id,
      status: "CLOSED",
      lockReason: { reason: "REPEATED_MEDIUM_SCORES", activeCount: 3 } as never,
      strikeIds: [pnStrike.id],
      resolution: "UNLOCKED",
      reviewedBy: manager.id,
      reviewedAt: daysAgo(30),
      unlockReason: "Verified in person. GPS anomalies attributed to construction-zone interference near clinic. Rep cleared to resume field work.",
      createdAt: daysAgo(35),
    },
  });

  // Amit Singh — 5 active strikes → LOCKED → PENDING case with a rep appeal
  const amitStrikes = await Promise.all([
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[2]!.id,
        reason: "MOCK_LOCATION_SUSPECTED", fraudScore: 85,
        visitId: completedVisits[2]?.id,
        expiresAt: strikeExpiry, issuedBy: "system", issuedAt: daysAgo(30),
      },
    }),
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[2]!.id,
        reason: "HIGH_INTEGRITY_SCORE", fraudScore: 78,
        visitId: completedVisits[3]?.id,
        expiresAt: strikeExpiry, issuedBy: "system", issuedAt: daysAgo(22),
      },
    }),
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[2]!.id,
        reason: "REPEATED_MEDIUM_SCORES", fraudScore: 65,
        visitId: completedVisits[4]?.id,
        expiresAt: strikeExpiry, issuedBy: "system", issuedAt: daysAgo(15),
      },
    }),
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[2]!.id,
        reason: "MOCK_LOCATION_SUSPECTED", fraudScore: 92,
        visitId: completedVisits[5]?.id,
        expiresAt: strikeExpiry, issuedBy: "system", issuedAt: daysAgo(8),
      },
    }),
    prisma.strike.create({
      data: {
        tenantId: tenant.id, userId: mrs[2]!.id,
        reason: "HIGH_INTEGRITY_SCORE", fraudScore: 81,
        expiresAt: strikeExpiry, issuedBy: "system", issuedAt: daysAgo(3),
      },
    }),
  ]);
  await prisma.user.update({
    where: { id: mrs[2]!.id },
    data: {
      accountStatus: "LOCKED",
      lockedAt: daysAgo(3),
      lockReason: { reason: "MOCK_LOCATION_SUSPECTED", activeCount: 5, triggeringStrikeId: amitStrikes[3]!.id } as never,
      currentCaseId: "PR-2026-000002",
    },
  });
  await prisma.caseSequence.upsert({
    where: { tenantId: tenant.id },
    update: { year: 2026, counter: 2 },
    create: { tenantId: tenant.id, year: 2026, counter: 2 },
  });
  await prisma.unlockRequest.create({
    data: {
      caseId: "PR-2026-000002",
      tenantId: tenant.id, repId: mrs[2]!.id,
      status: "PENDING",
      lockReason: { reason: "MOCK_LOCATION_SUSPECTED", activeCount: 5 } as never,
      strikeIds: amitStrikes.map((s) => s.id),
      appeal: {
        message: "I was visiting hospitals in a basement-floor pharmacy cluster with no direct GPS signal. I have never installed or used a fake GPS app. Please review my location history — the pharmacy is well within my assigned territory.",
        submittedAt: daysAgo(1),
      } as never,
      createdAt: daysAgo(3),
    },
  });

  /* ─── DONE ────────────────────────────────────────────────────────────── */
  const line = "─".repeat(55);
  console.log(`\n✓ Full demo data seeded for tenant "${tenant.name}"\n`);
  console.log(line);
  console.log("  25 doctors · 60 visits · 40 DCRs · 50 samples · 40 expenses");
  console.log("  Location trails + daily GPS trails + live locations seeded");
  console.log("  Routes · tour plans · coverage · compliance · e-detailing · events");
  console.log("  Stockists · chemists · orders · schemes · badges · alerts");
  console.log("  Strikes · access-review cases (1 PENDING + 1 CLOSED) seeded");
  console.log(line + "\n");
}
