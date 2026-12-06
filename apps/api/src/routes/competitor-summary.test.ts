// Competitor share of voice is computed, not invented.
//
// This route used to return a hardcoded literal — Cipla 0.32, Sun Pharma 0.28,
// Lupin 0.18 — identical for every tenant, while its own comment claimed the
// numbers came from RCPA aggregation. Two screens present it as competitive
// intelligence: the owner's Competitor Radar on mobile and the web analytics
// page. Fabricated market share shown to a pharma customer as real data is a
// compliance problem rather than a placeholder, which is why this file exists.
//
// The property that matters most is the last one: a tenant that has recorded no
// RCPA must see nothing. Returning somebody else's numbers — or any numbers at
// all — is the failure this guards against.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, redisMock } = vi.hoisted(() => ({
  prismaMock: { rcpaEntry: { findMany: vi.fn() } },
  // Cache miss throughout, so every test exercises the computation.
  redisMock: { get: vi.fn(async () => null), setex: vi.fn(async () => "OK") },
}));

vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("../queues.js", () => ({ redis: redisMock }));

const { analyticsRoutes } = await import("./analytics.js");

interface Metric {
  competitor: string;
  shareOfVoice: number;
  units: number;
}
interface Specialty {
  specialty: string;
  auditedUnits: number;
  metrics: Metric[];
}

async function get(): Promise<{ specialties: Specialty[]; basis: string; windowDays: number }> {
  const app = Fastify();
  app.decorate("requireRole", () => async (req: { user?: unknown }) => {
    req.user = { tenantId: "t1", sub: "u1", role: "admin" };
  });
  await app.register(analyticsRoutes, { prefix: "/analytics" });

  const res = await app.inject({ method: "GET", url: "/analytics/competitor-summary" });
  await app.close();
  return res.json();
}

/** One RCPA row as the route selects it. */
const entry = (
  company: string,
  qtyPerMonth: number,
  specialty: string,
  source: "own" | "third_party" = "third_party",
) => ({ source, company, qtyPerMonth, doctor: { specialty } });

beforeEach(() => {
  vi.clearAllMocks();
  redisMock.get.mockResolvedValue(null);
});

describe("with no RCPA recorded", () => {
  it("returns nothing rather than fabricating a market", async () => {
    prismaMock.rcpaEntry.findMany.mockResolvedValue([]);

    const body = await get();

    expect(body.specialties).toEqual([]);
  });
});

describe("share of voice", () => {
  it("is computed from recorded units within a specialty", async () => {
    prismaMock.rcpaEntry.findMany.mockResolvedValue([
      entry("Cipla", 30, "Cardiology"),
      entry("Sun Pharma", 10, "Cardiology"),
    ]);

    const body = await get();
    const cardiology = body.specialties.find((s) => s.specialty === "Cardiology")!;

    expect(cardiology.auditedUnits).toBe(40);
    expect(cardiology.metrics.find((m) => m.competitor === "Cipla")!.shareOfVoice).toBeCloseTo(0.75);
    expect(cardiology.metrics.find((m) => m.competitor === "Sun Pharma")!.shareOfVoice).toBeCloseTo(0.25);
  });

  it("sums to one within each specialty", async () => {
    prismaMock.rcpaEntry.findMany.mockResolvedValue([
      entry("Cipla", 7, "Neurology"),
      entry("Lupin", 11, "Neurology"),
      entry("Torrent", 3, "Neurology"),
    ]);

    const body = await get();
    const total = body.specialties[0]!.metrics.reduce((sum, m) => sum + m.shareOfVoice, 0);

    expect(total).toBeCloseTo(1);
  });

  it("keeps specialties separate", async () => {
    // A brand strong in cardiology must not inherit that share in neurology.
    prismaMock.rcpaEntry.findMany.mockResolvedValue([
      entry("Cipla", 100, "Cardiology"),
      entry("Lupin", 10, "Neurology"),
    ]);

    const body = await get();

    expect(body.specialties).toHaveLength(2);
    for (const s of body.specialties) {
      expect(s.metrics).toHaveLength(1);
      expect(s.metrics[0]!.shareOfVoice).toBeCloseTo(1);
    }
  });

  it("aggregates our own brands under one label", async () => {
    // The question this answers is "us versus them", so our principals are not
    // split against each other.
    prismaMock.rcpaEntry.findMany.mockResolvedValue([
      entry("Neusaat", 10, "Cardiology", "own"),
      entry("Neusaat Vet", 10, "Cardiology", "own"),
      entry("Cipla", 20, "Cardiology"),
    ]);

    const body = await get();
    const ours = body.specialties[0]!.metrics.filter((m) => m.competitor === "Our brands");

    expect(ours).toHaveLength(1);
    expect(ours[0]!.units).toBe(20);
  });

  it("carries the audited volume so a share can be judged", async () => {
    // A 60% share of five audited scripts is not a finding, and a reader cannot
    // tell that from the percentage alone.
    prismaMock.rcpaEntry.findMany.mockResolvedValue([entry("Cipla", 3, "Dermatology")]);

    const body = await get();

    expect(body.specialties[0]!.auditedUnits).toBe(3);
    expect(body.basis).toBe("rcpa");
  });

  it("orders competitors strongest first", async () => {
    prismaMock.rcpaEntry.findMany.mockResolvedValue([
      entry("Small", 1, "Cardiology"),
      entry("Big", 50, "Cardiology"),
      entry("Middle", 10, "Cardiology"),
    ]);

    const body = await get();

    expect(body.specialties[0]!.metrics.map((m) => m.competitor)).toEqual([
      "Big",
      "Middle",
      "Small",
    ]);
  });

  it("groups a doctor with no speciality rather than dropping the row", async () => {
    // `Doctor.specialty` is free text and can be blank. Dropping those entries
    // would quietly shrink every denominator they belong to.
    prismaMock.rcpaEntry.findMany.mockResolvedValue([entry("Cipla", 5, "   ")]);

    const body = await get();

    expect(body.specialties[0]!.specialty).toBe("Not recorded");
  });
});

describe("scoping", () => {
  it("reads only this tenant's entries, within the audit window", async () => {
    prismaMock.rcpaEntry.findMany.mockResolvedValue([]);

    await get();

    const where = prismaMock.rcpaEntry.findMany.mock.calls[0]![0].where;
    expect(where.tenantId).toBe("t1");
    // An RCPA entry is a snapshot of current prescribing; a wider window mixes
    // in prescribing that has since changed.
    expect(where.createdAt.gte).toBeInstanceOf(Date);
  });
});
