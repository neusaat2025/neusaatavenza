/**
 * Rules every report in the catalogue must obey.
 *
 * This is the file that keeps the catalogue honest as it grows past a hundred
 * definitions. Each assertion below stands for a mistake that is invisible in
 * review and only shows up as a wrong number, an empty sheet, or somebody's data
 * on the wrong screen.
 *
 * The source scan at the end is the important one: it checks that every report
 * body actually calls `ctx.where()`. A report that builds a bare Prisma `where`
 * instead still compiles, still returns rows, and quietly serves the whole
 * tenant — there is no runtime signal at all.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { registerAllReports, LEGACY_REPORT_IDS } from "./definitions/index.js";
import { allReports, canRun, catalogueFor, getReport } from "./registry.js";
import { REPORT_CATEGORIES } from "./types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFINITIONS_DIR = path.join(HERE, "definitions");

beforeAll(() => {
  registerAllReports();
});

describe("the catalogue", () => {
  it("has reports in it", () => {
    // Guards every assertion below from passing vacuously on an empty registry.
    expect(allReports().length).toBeGreaterThan(0);
  });

  // Product rule: no "fraud" or "cheat" wording anywhere a user reads it
  // (the mobile Reports list showed "Visit Integrity / Fraud Score", 2026-12-07).
  it("never says fraud or cheat in a name, description or column", () => {
    const offenders = allReports().flatMap((d) =>
      [d.name, d.description, ...d.columns.map((c) => c.header)]
        .filter((text) => /fraud|cheat/i.test(text))
        .map((text) => `${d.id}: ${text}`),
    );
    expect(offenders).toEqual([]);
  });

  it("gives every report a unique id", () => {
    // `register` throws on a duplicate, so this mostly documents the rule — but
    // it also catches an id that differs only by case or a stray space.
    const ids = allReports().map((d) => d.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses wire-safe ids", () => {
    // Ids travel in query strings, filenames and the audit trail.
    for (const d of allReports()) {
      expect(d.id, `${d.name} has a non wire-safe id`).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("puts every report in a known category", () => {
    for (const d of allReports()) {
      expect(REPORT_CATEGORIES, `${d.id}`).toContain(d.category);
    }
  });

  it("leaves no category empty", () => {
    // An empty category renders as a tab or chip with nothing behind it, which
    // reads to a user as a broken screen rather than an unbuilt section.
    const populated = new Set(allReports().map((d) => d.category));
    const empty = REPORT_CATEGORIES.filter((c) => !populated.has(c));

    expect(empty, `these categories have no reports: ${empty.join(", ")}`).toEqual([]);
  });

  it("offers a default format the report actually supports", () => {
    // Otherwise the UI's one-tap download asks for a format the route refuses.
    for (const d of allReports()) {
      expect(d.formats, `${d.id}`).toContain(d.defaultFormat);
      expect(d.formats.length, `${d.id} declares no format`).toBeGreaterThan(0);
    }
  });

  it("gives every report at least one column", () => {
    // A definition with no columns renders a workbook with a header row and
    // nothing else — which looks like "no data" rather than a broken report.
    for (const d of allReports()) {
      expect(d.columns.length, `${d.id} has no columns`).toBeGreaterThan(0);
    }
  });

  it("gives every column a distinct key", () => {
    for (const d of allReports()) {
      const keys = d.columns.map((c) => c.key);
      expect(new Set(keys).size, `${d.id} repeats a column key`).toBe(keys.length);
    }
  });

  it("names an audience for every report", () => {
    for (const d of allReports()) {
      expect(d.audience.length, `${d.id} is visible to nobody`).toBeGreaterThan(0);
    }
  });

  it("marks anything an MR can see as self-scoped", () => {
    // Without it a rep is handed a manager's question with one rep's rows in it,
    // which reads as a broken report.
    for (const d of allReports()) {
      if (d.audience.includes("mr")) {
        expect(d.selfScoped, `${d.id} is offered to MRs but is not selfScoped`).toBe(true);
      }
    }
  });

  it("keeps every legacy alias pointing at a report that exists", () => {
    // A dangling alias turns an existing customer's saved download into a 404.
    for (const [legacy, current] of Object.entries(LEGACY_REPORT_IDS)) {
      expect(getReport(current), `alias ${legacy} -> ${current} is dangling`).toBeDefined();
    }
  });
});

describe("who sees what", () => {
  const user = (role: "mr" | "manager" | "admin") => ({ sub: "u", tenantId: "t", role });

  it("offers an MR only self-scoped reports", () => {
    const forRep = catalogueFor(user("mr"));

    for (const entry of forRep) {
      const d = getReport(entry.id)!;
      expect(d.selfScoped, `${d.id}`).toBe(true);
      expect(d.audience).toContain("mr");
    }
  });

  it("never offers a report the caller could not then run", () => {
    // The catalogue and the run guard must agree, or the UI shows a card that
    // 403s when tapped.
    for (const role of ["mr", "manager", "admin"] as const) {
      for (const entry of catalogueFor(user(role))) {
        expect(canRun(user(role), getReport(entry.id)!), `${role} / ${entry.id}`).toBe(true);
      }
    }
  });

  it("gives an admin at least as much as a manager", () => {
    const managerIds = new Set(catalogueFor(user("manager")).map((e) => e.id));
    const adminIds = new Set(catalogueFor(user("admin")).map((e) => e.id));

    for (const id of managerIds) {
      expect(adminIds, `admin cannot see ${id} but a manager can`).toContain(id);
    }
  });
});

describe("search", () => {
  it("finds a report by a word in its name", () => {
    const hits = catalogueFor({ sub: "u", tenantId: "t", role: "admin" }, "missed");

    expect(hits.map((h) => h.id)).toContain("missed_call_report");
  });

  it("finds a report by the abbreviation people actually type", () => {
    // The reason keywords exist: a manager searches "DCR", not "day-wise call
    // report for each representative".
    const hits = catalogueFor({ sub: "u", tenantId: "t", role: "admin" }, "DCR");

    expect(hits.length).toBeGreaterThan(0);
  });

  it("returns nothing for a term that matches nothing", () => {
    const hits = catalogueFor({ sub: "u", tenantId: "t", role: "admin" }, "zzzznope");

    expect(hits).toEqual([]);
  });

  it("searches within the caller's permission, not the whole catalogue", () => {
    const forRep = catalogueFor({ sub: "u", tenantId: "t", role: "mr" }, "approval");

    for (const entry of forRep) {
      expect(getReport(entry.id)!.selfScoped).toBe(true);
    }
  });
});

describe("every report body scopes itself", () => {
  /** Definition files, excluding the index and any tests. */
  function definitionFiles(): string[] {
    return fs
      .readdirSync(DEFINITIONS_DIR)
      .filter((f) => f.endsWith(".ts") && f !== "index.ts" && !f.includes(".test."))
      .map((f) => path.join(DEFINITIONS_DIR, f));
  }

  it("finds the definition files", () => {
    expect(definitionFiles().length).toBeGreaterThan(0);
  });

  it("calls ctx.where() in every run body", () => {
    // A report that builds its own `where` object compiles, returns rows, and
    // serves the entire tenant. There is no runtime signal, so it is caught here.
    const offenders: string[] = [];

    for (const file of definitionFiles()) {
      const source = fs.readFileSync(file, "utf8");
      // Split on the run bodies; each definition has exactly one.
      const bodies = source.split(/async run\(ctx\)/).slice(1);
      for (const [i, body] of bodies.entries()) {
        // Allows an explicit type argument — `ctx.where<Prisma.XWhereInput>()` —
        // which a report with no extra filter needs in order to say which model
        // it is querying.
        const scoped = /ctx\.(where|scopeFragment)\s*(<[^>]*>)?\s*\(/.test(body);
        if (!scoped) offenders.push(`${path.basename(file)} run body #${i + 1}`);
      }
    }

    expect(offenders, `these run bodies never scope their query:\n${offenders.join("\n")}`)
      .toEqual([]);
  });

  it("justifies every hand-built tenantId query", () => {
    // The other half of the same mistake: remembering the tenant but forgetting
    // the caller's row scope, which leaks across a tenant's own managers.
    //
    // Not forbidden outright, because a secondary lookup keyed by ids that came
    // out of an already-scoped query is legitimate and sometimes unavoidable —
    // `RepTarget` has no relation to `User`, so budgets have to be fetched
    // separately. Such a query must carry a `scope-ok:` comment saying why it
    // cannot widen the report, which puts the exception in front of a reviewer
    // instead of leaving it to be noticed.
    const offenders: string[] = [];

    for (const file of definitionFiles()) {
      const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        const handBuilt =
          /where:\s*\{\s*tenantId/.test(line) || /tenantId:\s*ctx\.user\.tenantId/.test(line);
        if (!handBuilt) return;

        // Look back a few lines for the justification.
        const window = lines.slice(Math.max(0, i - 4), i + 1).join("\n");
        if (!window.includes("scope-ok")) {
          offenders.push(`${path.basename(file)}:${i + 1}  ${line.trim()}`);
        }
      });
    }

    const guidance =
      'build the where with ctx.where(), or add a "scope-ok:" comment explaining ' +
      "why this cannot widen the report";
    expect(offenders, `${guidance}:\n${offenders.join("\n")}`).toEqual([]);
  });
});
