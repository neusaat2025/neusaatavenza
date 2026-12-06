import type { Prisma } from "@prisma/client";

import { prisma } from "../../db.js";
import { headquartersByTerritory } from "../../services/org-mapping.js";
import { money } from "./shared.js";
import { unitColumns,unitFields } from './product-units.js';
import { UNIT_SELECT } from '../../services/product-units.js';
import type { ReportDefinition, ReportRow } from "../types.js";

/**
 * Master data.
 *
 * Two jobs: give HO the customer lists it asks for, and surface the master-data
 * problems that quietly corrupt every other report.
 *
 * The hygiene reports matter more than they look. A doctor whose `territoryId`
 * is null belongs to no rep's coverage universe, so they are invisible in every
 * coverage figure — which reads as *good* coverage rather than missing data. A
 * doctor listed by two reps is counted twice in the denominator. Neither shows
 * up as an error anywhere else in the product.
 *
 * A consistency wrinkle to keep in mind while reading these: `Doctor.tier` and
 * `Farm.tier` are free `String`, `Chemist.tier` is a typed enum, `Stockist` has
 * no tier at all, and `Doctor.category` duplicates `Doctor.tier`. All four
 * masters also carry a legacy free-text `territory` beside `territoryId`.
 */

export const doctorMaster: ReportDefinition = {
  id: "doctor_master",
  name: "Doctor Master",
  description: "The full doctor list with class, speciality, territory and contact details.",
  category: "masters",
  keywords: ["doctor list", "master", "prescriber", "customer master", "doctor master"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["territories", "doctorClass", "speciality"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  scopeBy: "territory",
  heavy: true,
  columns: [
    { key: "code", header: "Code", width: 14 },
    { key: "name", header: "Doctor", width: 30 },
    { key: "speciality", header: "Speciality", width: 20 },
    { key: "qualification", header: "Qualification", width: 18 },
    { key: "tier", header: "Class", width: 8 },
    { key: "doctorType", header: "Type", width: 14 },
    { key: "division", header: "Division", width: 12 },
    { key: "territory", header: "Headquarter", width: 18 },
    { key: "headquarter", header: "Headquarter", width: 18 },
    { key: "city", header: "City", width: 16 },
    { key: "state", header: "State", width: 16 },
    { key: "phone", header: "Phone", width: 14 },
    { key: "email", header: "Email", width: 26 },
    { key: "expectedBusiness", header: "Expected Business", width: 18 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.DoctorWhereInput = {
      ...(ctx.filters.doctorClass ? { tier: ctx.filters.doctorClass } : {}),
    };

    // The tree is tenant reference data, not scoped rows: every caller sees the
    // same geography, and what `ctx.where` scopes is which doctors they may see.
    const [units, territories] = await Promise.all([
      // The org tree is tenant reference data, not rows this report serves:
      // every caller sees the same geography, and scoping it too would hide the
      // HQ of a doctor the caller *can* see.
      // scope-ok: reference lookup, cannot widen which doctors are counted.
      prisma.orgUnit.findMany({
        where: { tenantId: ctx.user.tenantId },
        select: { id: true, name: true, type: true, parentId: true },
      }),
      // The org tree is tenant reference data, not rows this report serves:
      // every caller sees the same geography, and scoping it too would hide the
      // HQ of a doctor the caller *can* see.
      // scope-ok: reference lookup, cannot widen which doctors are counted.
      prisma.territory.findMany({
        where: { tenantId: ctx.user.tenantId },
        select: { id: true, name: true, city: true, orgUnitId: true },
      }),
    ]);
    const hqByTerritory = headquartersByTerritory(units, territories);

    const doctors = await prisma.doctor.findMany({
      where: ctx.where(filter),
      select: {
        code: true,
        name: true,
        specialty: true,
        qualification: true,
        tier: true,
        doctorType: true,
        division: true,
        territory: true,
        territoryId: true,
        city: true,
        state: true,
        phone: true,
        email: true,
        expectedBusiness: true,
        territoryRef: { select: { name: true } },
      },
      orderBy: [{ name: "asc" }],
    });

    return doctors.map((d) => ({
      code: d.code,
      name: d.name,
      speciality: d.specialty,
      qualification: d.qualification,
      tier: d.tier,
      doctorType: d.doctorType.replace(/_/g, " "),
      division: d.division,
      // The master name where the reference resolves, falling back to the legacy
      // free-text column for rows the backfill could not match.
      territory: d.territoryRef?.name ?? d.territory ?? "—",
      // Derived from the org tree rather than read off the doctor. The
      // `headquarter` column was a free-text box on the form, so it was a second
      // answer to a question territory → area → region → zone → HQ already
      // answers — and the typed one went stale the moment a territory was
      // re-hung. See `headquartersByTerritory`.
      headquarter: (d.territoryId && hqByTerritory.get(d.territoryId)) || "Not mapped",
      city: d.city,
      state: d.state,
      phone: d.phone,
      email: d.email,
      // A range band like "10000-25000", stored as a string rather than a number.
      expectedBusiness: d.expectedBusiness,
    }));
  },
};

export const territoryAssignmentMap: ReportDefinition = {
  id: "territory_assignment_map",
  name: "Territory & Rep Assignment Map",
  description: "Which representatives work which territories, and which have no rep at all.",
  category: "masters",
  keywords: ["territory", "assignment", "mapping", "vacant", "beat", "allocation"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["territories"],
  audience: ["manager", "admin"],
  scopeBy: "territory",
  scopeColumns: { territory: "id" },
  columns: [
    { key: "territory", header: "Headquarter", width: 24 },
    { key: "city", header: "City", width: 18 },
    { key: "orgUnit", header: "Org Unit", width: 20 },
    { key: "manager", header: "Headquarter Head", width: 24 },
    { key: "reps", header: "Representatives", width: 40 },
    { key: "repCount", header: "Reps", type: "number", width: 8 },
    { key: "vacant", header: "Vacant", width: 9 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    // Scoped on `id`, because here the territory *is* the row rather than a
    // foreign key on it.
    const territories = await prisma.territory.findMany({
      where: ctx.where<Prisma.TerritoryWhereInput>(),
      select: {
        name: true,
        city: true,
        manager: { select: { name: true } },
        orgUnit: { select: { name: true } },
        reps: { select: { name: true } },
        assignments: { select: { isPrimary: true, rep: { select: { name: true } } } },
      },
      orderBy: [{ name: "asc" }],
    });

    return territories.map((t) => {
      // Both places an assignment lives: the many-to-many and the legacy single
      // column on the user. A rep in either counts as covering the territory.
      const names = new Set<string>();
      for (const r of t.reps) names.add(r.name);
      for (const a of t.assignments) if (a.rep) names.add(a.rep.name);

      return {
        territory: t.name,
        city: t.city,
        orgUnit: t.orgUnit?.name ?? "—",
        manager: t.manager?.name ?? "—",
        reps: names.size ? [...names].sort().join(", ") : "—",
        repCount: names.size,
        // "Vacant territory" is a standard filter in Indian SFA reporting, and
        // the thing a manager wants to find first.
        vacant: names.size === 0 ? "Yes" : "No",
      };
    });
  },
};

export const unmappedCustomers: ReportDefinition = {
  id: "unmapped_customers",
  name: "Unmapped Customers (Master Hygiene)",
  description:
    "Doctors, chemists, stockists and farms with no territory reference — invisible to every coverage figure.",
  category: "masters",
  keywords: ["hygiene", "unmapped", "no territory", "orphan", "data quality", "master data"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: [],
  audience: ["admin"],
  // Deliberately tenant-wide: a customer belonging to no territory cannot be
  // found by a territory-scoped query, which is precisely the defect being
  // reported. Scoping this by territory would return an empty sheet and imply
  // the data were clean.
  scopeBy: "tenant",
  heavy: true,
  columns: [
    { key: "kind", header: "Type", width: 12 },
    { key: "code", header: "Code", width: 14 },
    { key: "name", header: "Name", width: 32 },
    { key: "legacyTerritory", header: "Headquarter (legacy text)", width: 22 },
    { key: "city", header: "City", width: 18 },
    { key: "problem", header: "Problem", width: 34 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const unmapped: Prisma.DoctorWhereInput = { territoryId: null };

    const [doctors, chemists, stockists, farms] = await Promise.all([
      prisma.doctor.findMany({
        where: ctx.where(unmapped),
        select: { code: true, name: true, territory: true, city: true },
      }),
      prisma.chemist.findMany({
        where: ctx.where<Prisma.ChemistWhereInput>({ territoryId: null }),
        select: { code: true, name: true, territory: true, city: true },
      }),
      prisma.stockist.findMany({
        where: ctx.where<Prisma.StockistWhereInput>({ territoryId: null }),
        select: { code: true, name: true, territory: true, city: true },
      }),
      prisma.farm.findMany({
        where: ctx.where<Prisma.FarmWhereInput>({ territoryId: null }),
        select: { code: true, name: true, territory: true, city: true },
      }),
    ]);

    const describe = (
      kind: string,
      rows: Array<{ code: string | null; name: string; territory: string | null; city: string | null }>,
    ): ReportRow[] =>
      rows.map((r) => ({
        kind,
        code: r.code,
        name: r.name,
        legacyTerritory: r.territory,
        city: r.city,
        // The two cases need different fixes, so they are named differently: a
        // typed territory that matches no master row is a spelling problem;
        // nothing at all is a missing assignment.
        problem: r.territory
          ? `Territory "${r.territory}" matches no master row`
          : "No territory recorded",
      }));

    return [
      ...describe("Doctor", doctors),
      ...describe("Chemist", chemists),
      ...describe("Stockist", stockists),
      ...describe("Farm", farms),
    ];
  },
};

export const duplicateDoctors: ReportDefinition = {
  id: "duplicate_doctors",
  name: "Duplicate / Common Doctor Report",
  description:
    "Doctors recorded more than once under the same name — each duplicate inflates coverage denominators.",
  category: "masters",
  keywords: ["duplicate", "de-duplication", "common doctor", "hygiene", "double counted"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: [],
  audience: ["admin"],
  // Tenant-wide on purpose: a duplicate pair usually straddles two territories,
  // and that is exactly the pair a territory-scoped query would never show.
  scopeBy: "tenant",
  heavy: true,
  columns: [
    { key: "name", header: "Doctor", width: 30 },
    { key: "count", header: "Records", type: "number", width: 10 },
    { key: "codes", header: "Codes", width: 30 },
    { key: "territories", header: "Territories", width: 34 },
    { key: "specialities", header: "Specialities", width: 30 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const doctors = await prisma.doctor.findMany({
      where: ctx.where<Prisma.DoctorWhereInput>(),
      select: { code: true, name: true, specialty: true, territory: true, city: true },
    });

    type Row = {
      name: string;
      count: number;
      codes: string[];
      territories: Set<string>;
      specialities: Set<string>;
    };
    const byName = new Map<string, Row>();

    for (const d of doctors) {
      // Matched on a normalised name: case and spacing differences are how the
      // same person ends up recorded twice, so an exact match would miss most
      // real duplicates. Nothing fuzzier than that — guessing that "R. Kumar"
      // and "Ravi Kumar" are one person is how a merge destroys real data.
      const key = d.name.trim().toLowerCase().replace(/\s+/g, " ");
      const row =
        byName.get(key) ??
        {
          name: d.name.trim(),
          count: 0,
          codes: [] as string[],
          territories: new Set<string>(),
          specialities: new Set<string>(),
        };
      row.count += 1;
      if (d.code) row.codes.push(d.code);
      row.territories.add(d.territory ?? d.city ?? "—");
      if (d.specialty) row.specialities.add(d.specialty);
      byName.set(key, row);
    }

    return [...byName.values()]
      .filter((r) => r.count > 1)
      .map((r) => ({
        name: r.name,
        count: r.count,
        codes: r.codes.join(", ") || "—",
        territories: [...r.territories].sort().join(", "),
        specialities: [...r.specialities].sort().join(", "),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  },
};

export const productPriceList: ReportDefinition = {
  id: "product_price_list",
  name: "Product & Price List",
  description: "Products with MRP, PTR, PTS, pack size, HSN and GST rate.",
  category: "masters",
  keywords: ["product list", "price list", "MRP", "PTR", "PTS", "HSN", "rate list"],
  formats: ["xlsx", "pdf"],
  defaultFormat: "xlsx",
  filters: ["products"],
  audience: ["mr", "manager", "admin"],
  selfScoped: true,
  // A price list belongs to the company, not to a rep or a territory.
  scopeBy: "tenant",
  columns: [
    ...unitColumns,
    { key: "name", header: "Product", width: 32 },
    { key: "principal", header: "Principal", width: 22 },
    { key: "category", header: "Category", width: 18 },
    { key: "packSize", header: "Pack", width: 12 },
    { key: "mrp", header: "MRP", type: "money", width: 12 },
    { key: "ptr", header: "PTR", type: "money", width: 12 },
    { key: "pts", header: "PTS", type: "money", width: 12 },
    { key: "hsnCode", header: "HSN", width: 12 },
    { key: "gstPercent", header: "GST %", type: "number", width: 9 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const filter: Prisma.ProductWhereInput = {
      ...(ctx.filters.productIds?.length ? { id: { in: ctx.filters.productIds } } : {}),
    };

    const products = await prisma.product.findMany({
      where: ctx.where(filter),
      select: {
        name: true,
        category: true,
        packSize: true,
        ...UNIT_SELECT,
        mrp: true,
        ptr: true,
        pts: true,
        hsnCode: true,
        gstPercent: true,
        principal: { select: { name: true } },
      },
      orderBy: [{ name: "asc" }],
    });

    return products.map((p) => ({
      ...unitFields(p),
      name: p.name,
      principal: p.principal?.name ?? "—",
      category: p.category,
      packSize: p.packSize,
      mrp: money(p.mrp),
      ptr: money(p.ptr),
      pts: money(p.pts),
      hsnCode: p.hsnCode,
      gstPercent: money(p.gstPercent),
    }));
  },
};

export const userHierarchy: ReportDefinition = {
  id: "user_hierarchy",
  name: "User & Reporting Hierarchy",
  description: "Every user with their role, manager, territory and account status.",
  category: "masters",
  keywords: ["user list", "hierarchy", "reporting line", "org", "employee", "team"],
  formats: ["xlsx"],
  defaultFormat: "xlsx",
  filters: ["employeeStatus"],
  audience: ["manager", "admin"],
  scopeBy: "tenant",
  columns: [
    { key: "name", header: "Name", width: 24 },
    { key: "email", header: "Email", width: 28 },
    { key: "role", header: "Role", width: 13 },
    { key: "manager", header: "Reports To", width: 24 },
    { key: "territory", header: "Headquarter", width: 20 },
    { key: "orgUnit", header: "Org Unit", width: 20 },
    { key: "status", header: "Account", width: 11 },
    { key: "phone", header: "Phone", width: 14 },
  ],
  async run(ctx): Promise<ReportRow[]> {
    const users = await prisma.user.findMany({
      where: ctx.where<Prisma.UserWhereInput>(),
      select: {
        name: true,
        email: true,
        role: true,
        phone: true,
        accountStatus: true,
        manager: { select: { name: true } },
        territory: { select: { name: true } },
        orgUnit: { select: { name: true } },
      },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    });

    return users.map((u) => ({
      name: u.name,
      email: u.email,
      role: u.role.replace(/_/g, " "),
      // `User.managerId` is the reporting line of record; the OrgUnit tree is
      // geography. The two are independent and can disagree, so both are shown.
      manager: u.manager?.name ?? "—",
      territory: u.territory?.name ?? "—",
      orgUnit: u.orgUnit?.name ?? "—",
      status: u.accountStatus,
      phone: u.phone,
    }));
  },
};

export const masterReports: ReportDefinition[] = [
  doctorMaster,
  territoryAssignmentMap,
  unmappedCustomers,
  duplicateDoctors,
  productPriceList,
  userHierarchy,
];
