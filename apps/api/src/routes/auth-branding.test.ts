import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { tenant: { findFirst } } }));

const { authRoutes } = await import("./auth.js");

const companies: Record<string, { name: string; settings: unknown }> = {
  acme: { name: "Acme Pharma", settings: { branding: { title: "Acme field team" } } },
  zen: { name: "Zen Labs", settings: {} },
  // Stored before branding was limited to the display name and logo.
  renamer: { name: "Renamer Ltd", settings: { branding: { title: "Renamer", appName: "RenamerApp", subtitle: "Our own suite", browserTitle: "RENAMER", iconText: "XYZ" } } },
};

async function branding(query = "") {
  const app = Fastify();
  await app.register(authRoutes, { prefix: "/auth" });
  const res = await app.inject({ method: "GET", url: `/auth/branding${query}` });
  expect(res.statusCode).toBe(200);
  return res.json().branding as { title: string; appName: string; subtitle: string; browserTitle: string; iconText: string };
}

describe("login page branding", () => {
  beforeEach(() => {
    findFirst.mockImplementation(async ({ where }: { where?: { slug?: string } }) => (where?.slug ? companies[where.slug] ?? null : companies.acme));
  });
  afterEach(() => {
    delete process.env.PRIMARY_TENANT_SLUG;
    vi.clearAllMocks();
  });

  it("shows the product, never some company, when no company is named", async () => {
    expect(await branding()).toMatchObject({ title: "Neusaat Avenza", appName: "Neusaat Avenza" });
    expect(await branding("?tenant=nobody")).toMatchObject({ title: "Neusaat Avenza" });
    for (const [args] of findFirst.mock.calls) expect(args.where?.slug).toBeTruthy();
  });

  it("shows a company's branding on its own login link", async () => {
    expect(await branding("?tenant=acme")).toMatchObject({ title: "Acme field team" });
    expect(await branding("?tenant=zen")).toMatchObject({ title: "Zen Labs" });
  });

  it("uses the install's own company when one is configured", async () => {
    process.env.PRIMARY_TENANT_SLUG = "zen";
    expect(await branding()).toMatchObject({ title: "Zen Labs" });
  });

  it("never lets a company rename the product", async () => {
    expect(await branding("?tenant=renamer")).toMatchObject({
      title: "Renamer", appName: "Neusaat Avenza", subtitle: "Field intelligence suite", browserTitle: "Neusaat Avenza", iconText: "R",
    });
  });
});
