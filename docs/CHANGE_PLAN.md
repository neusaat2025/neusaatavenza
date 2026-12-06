# PharmaRep OS — Client Feedback Change Plan

**Version:** Draft 1 · **Date:** 2026-07-05 · **Status:** Awaiting client review

This document is a full analysis of the 20 client-feedback items against the current codebase.
For **each** item it lists exactly what changes on the **frontend**, **backend**, and **database
schema**, whether it is **new** or a **modification**, and a **feasibility / compliance** note.
Items that are not feasible or not recommended are called out explicitly.

---

## 0. Decisions locked with client

| Topic | Decision |
|---|---|
| Maps & routing | **Free / open-source: OSRM road routing + OpenStreetMap tiles + Nominatim/OpenRouteService geocoding.** No Google billing account. |
| Farm / veterinary | **Separate master entity** (own page, visits, coverage, orders) with auto-code `MGFM`. |
| Existing data | **No real production data yet** — schemas can change freely (no backfill/migration risk). |
| Delivery | One consolidated plan, all items treated as equal priority. |
| Auto-codes | **Tenant-configurable prefix (default `MG`) + entity code + 6-digit sequence**, e.g. `MGDT000001`. |

**Standing product rule:** user-facing copy must never use the words "fraud" or "cheat".

---

## 1. Current-state facts (verified in codebase)

These facts drive the plan and explain why some items are small and others are large.

| Area | Current reality |
|---|---|
| Web app | Next.js 15 App Router, pages under `apps/web/app/(app)/*`, design tokens in `globals.css`. |
| API | Fastify 5 (ESM, `.js` import suffixes), routes in `apps/api/src/routes/*.ts` (53 files). |
| DB | Prisma 6, schema at `apps/api/prisma/schema.prisma`. IDs are `cuid()`. Every model is tenant-scoped. |
| Auto-code precedent | Only `CaseSequence` → `PR-YYYY-NNNNNN` exists (`strike-engine.service.ts`). No doctor/stockist/chemist codes. |
| Bulk upload | Client parses Excel via `apps/web/lib/excel.ts` (SheetJS) and POSTs JSON. **No server CSV/XLSX parser.** Only inventory uses it today. |
| WhatsApp | **Real Meta Cloud API** already wired (`whatsapp.service.ts`, `sendText`, PHI-blocked, per-tenant encrypted creds). |
| Routing/maps | Local Haversine + nearest-neighbor only (`routes.ts`). Leaflet is display-only. **No external routing/geocoding.** |
| RBAC | Server module registry `MODULES[]` in `routes/rbac.ts`; new modules must be added there + default matrix. |
| `freeQty` | Already a column on `OrderItem` and `SecondaryOrderItem`. Primary order **input** does not yet accept it; secondary does. |
| Targets | `targets.ts` + `targets/page.tsx` + `RepTarget` are **functional today** — not a placeholder. |
| Farm / E-Learning | **Do not exist** anywhere. |

---

## 2. Cross-cutting foundations (build first — reused by many items)

These are shared building blocks. Doing them first prevents rework.

### 2.1 Auto-code service
- **New:** generalize the `CaseSequence` pattern into a `CodeSequence` (per-tenant, per-entity counter).
- **Schema:** new `CodeSequence { tenantId, entity, counter }`; add `code String @unique` (per tenant) to `Doctor`, `Stockist`, `Chemist`, `Farm`.
- **Backend:** `code.service.ts` → `allocateCode(tenantId, entity)`; prefix read from `tenant.settings.codePrefix` (default `MG`). Entity codes: `DT`, `ST`, `CT`, `FM`. Format `MG` + `DT` + `000001`.
- **Frontend:** show generated code (read-only) on create; column in list tables.
- **Feasibility:** 🟢 Straightforward — precedent already exists.

### 2.2 Farm master entity
- **New model** `Farm` mirroring `Stockist` (see item #13 for fields).
- **Backend:** `routes/farms.ts` (CRUD + bulk), RBAC module `farms`.
- **Frontend:** `app/(app)/farms/page.tsx`, fetchers in `lib/api.ts`.
- **Feasibility:** 🟡 Medium — new but follows the Stockist template.

### 2.3 "Clients" navigation group (item #12)
- **Frontend:** new section in `lib/nav.ts` named **Clients** containing Doctors, Stockists, Chemists, Farms (moved out of Field/Sales).
- **Feasibility:** 🟢 Small.

### 2.4 OSRM routing + geocoding service
- **New:** `maps.service.ts` calling OSRM `/trip` (optimized multi-stop) and `/route` (directions), plus Nominatim/ORS for address → lat/lng suggestions.
- **Config:** `OSRM_URL`, `GEOCODER_URL` / ORS key in API env.
- **Compliance flag:** ⚠️ Public Nominatim has a strict usage policy; at field-force volume we should **self-host Nominatim** or use an **OpenRouteService free API key**. Documented as an ops task.
- **Feasibility:** 🟡 Medium.

### 2.5 Generic bulk-upload
- **Frontend:** reuse `lib/excel.ts` (download-with-data + upload-preview-validate) for each new importer.
- **Backend:** add per-entity bulk endpoints that accept pre-parsed JSON arrays (same shape as `samples/bulk-adjust`), with row-level validation results.
- **Feasibility:** 🟡 Medium (repeated per entity).

---

## 3. Item-by-item plan

> Effort legend: 🟢 small · 🟡 medium · 🔴 large/complex · ⚠️ compliance/risk

### Item 1 — Dashboard cleanup + priority actions
- **Frontend:** trim the static tagline paragraph in `components/dashboard/HeroBanner.tsx`; add **Chemists** and **Farm** quick-action cards next to Doctors in `dashboard/page.tsx`.
- **Backend / Schema:** none.
- **New/Modify:** Modify. **Feasibility:** 🟢 (Farm card depends on §2.2).

### Item 2 — Merge Tour Plan + Route Planner into location-based Tour Plan
- **Concept change:** planning becomes **location-first**, not doctor-first. Rep picks an assigned/available location (named), searches/selects it on the map, then a nearby-doctors overlay lets them pick doctors at that location. Multiple locations → **"Plan my route"** → OSRM computes the optimized multi-stop driving order.
- **Frontend:**
  - Rework `tour-plan/page.tsx` into location-based flow with a map + nearby-entity overlay.
  - Remove the separate `routes/page.tsx` menu entry; fold its map into Tour Plan.
- **Backend:**
  - Merge `routes.ts` logic into the planner; replace nearest-neighbor with the OSRM service (§2.4) for real road distances/directions.
  - Extend tour-plan endpoints to store the optimized sequence.
- **Schema:** `TourPlanDay` — add `farmIds`, `stockistIds`, `routeOrder` (Json/array), `estimatedKm`. (`territoryId`, `doctorIds`, `chemistIds`, `jointWithId` already exist.)
- **New/Modify:** Major modify + merge.
- **Feasibility:** 🔴 Largest UX rework. **Note:** actual turn-by-turn driving navigation is **not recommended in-app** — deep-link to the device's Google/Apple Maps app for driving; the app only plans and shows the ordered route.

### Item 3 — New "Daily Plan" menu (Field)
- **Frontend:** new `app/(app)/daily-plan/page.tsx` — a per-day view for the logged-in rep showing planned stops, samples given, complements/gifts, date, and status. Role-aware (rep sees own; manager sees team).
- **Backend:** new aggregation endpoint joining `TourPlanDay` + `SampleAllocation`/`Sample` + `Visit` + `Expense` for a date.
- **Schema:** likely none (aggregation only); add a `complements`/gifts field to a visit/day if gift tracking is required.
- **RBAC:** new module `daily_plan`.
- **New/Modify:** New. **Feasibility:** 🟡 Medium.

### Item 4 — Coverage for Chemist & Farm
- **Frontend:** add **Chemists** and **Farms** tabs to `coverage/page.tsx` (today doctor-only, tier A/B/C).
- **Backend:** extend `coverage.ts` to compute universe/visited/coverage% per entity type.
- **Schema:** ensure Chemist/Farm carry a tier/category for frequency targets; extend `CoveragePlan` if per-entity frequencies are needed.
- **New/Modify:** Modify. **Feasibility:** 🟡 Medium.

### Item 5 — Doctors: more fields + reorder + auto-code + bulk upload
- **Schema (`Doctor`) — add:** `code` (auto), `salutation` (Mr/Mrs/Miss), `firstName`, `lastName`, `qualification`, `gender`, `hospitalClinic`, structured address (`street1`, `street2`, `landmark`, `taluk`, `city`, `district`, `state`, `pincode`), `email`, `division` (Veterinary/Human), `doctorType` (prescriber/non-prescriber), `category` (Class A/B/C — reuse tier), `expectedBusiness` (range enum: 0–1000 … 50000+), `headquarter`/`territory`. (Existing single `name` migrates to first/last.)
- **Frontend (`doctors/new`, `doctors/page.tsx`):**
  - Reorder form to the requested sequence.
  - **Searchable dropdowns** for Qualification and Specialty populated from master lists (add `QualificationCombobox`, reuse `SpecialtyCombobox`).
  - Map picker auto-fills address via geocoding **but must not override fields that are already filled**.
  - **Bulk upload** via `lib/excel.ts`; the map/location is **excluded from bulk** and set manually per record afterward.
- **Backend:** extend `doctors.ts` create/update schema; new `POST /doctors/bulk`; wire auto-code (§2.1).
- **New/Modify:** Major modify. **Feasibility:** 🔴 Large (schema + form + master data + bulk).

### Item 6 — Visits: types + validated Excel bulk upload
- **Schema (`Visit`):** add `visitType` enum (`doctor`, `chemist`, `stockist`, `farm`) and make target ids nullable (`doctorId?`, plus `chemistId?`, `stockistId?`, `farmId?`).
- **Frontend:** `visits/new` gains a visit-type selector and the matching target picker; bulk upload with row validation.
- **Backend:** `visits.ts` schema + new bulk endpoint.
- **Risk flag:** ⚠️ **Highest-risk item.** DCR, RCPA, Samples, and location-integrity currently assume every visit has a doctor. Those joins must be guarded so non-doctor visits don't break them.
- **New/Modify:** Modify (deep). **Feasibility:** 🔴 Complex. **Recommendation:** do this early and in isolation, before items that build on visits.

### Item 7 — RCPA rework
- **Schema (`RcpaEntry`):** add `chemistId?` (which chemist the doctor's Rx goes to), `source` enum (`own`/`third_party`), `productId?` (when own). Keep `brand`/`company` free-text for third-party.
- **Frontend (`rcpa/page.tsx`):** add chemist picker; "own vs third-party" toggle → own shows our product list, third-party shows brand + company text fields.
- **Quantity clarification:** "10 Rx" = **10 prescriptions per month**. Keep `qtyPerMonth`, relabel the control to "Prescriptions per month (Rx)". No schema change needed for that.
- **New/Modify:** Modify. **Feasibility:** 🟡 Medium.

### Item 8 — Samples: territory + purchase rate + column order
- **Schema (`Product`):** add `purchaseRate` (Decimal).
- **Frontend (`samples/page.tsx`):**
  - Distribution/History tab: add **Territory** column (derived from doctor or rep mapping).
  - Inventory tab: add **Purchase rate**; reorder columns so **HSN** sits next to Category, then **package size**, then the rest.
- **Backend:** include `purchaseRate` and derived territory in `samples/inventory` and distribution responses.
- **New/Modify:** Modify. **Feasibility:** 🟢 Small.

### Item 9 — Expenses: allowance rate cards + misc via DCR
- **Schema:** new `RateCard { tenantId, designation/role, perKmRate, daRate, ... }`; optionally `Expense.dcrId`.
- **Backend:** auto-compute the standard allowance from KM travelled (route `estimatedKm` / GPS trail) + designation; accept **miscellaneous expenses at DCR submission** and add them to the standard amount for a single approval.
- **Frontend:** DCR submission (mobile + web review) surfaces additional expenses; expenses page shows computed vs claimed.
- **Compliance:** ⚠️ keep the computation auditable (store rate + KM + result, not just the total). Client will supply the actual rate table.
- **New/Modify:** New model + modify. **Feasibility:** 🟡 Medium.

### Item 10 — DCR joint effort
- **Schema (`Dcr`):** add `jointWithIds String[]` (the `Visit.accompaniedById` field already models field-level joint work).
- **Backend:** when a rep marks a DCR as joint effort, make it visible to **every manager up the reporting chain** (walk `User.managerId`).
- **Frontend:** joint-effort toggle on submit; clicking it lists the above-level people.
- **New/Modify:** Modify. **Feasibility:** 🟡 Medium.

### Item 11 — DCR deviation schedule
- **Backend:** new endpoint comparing the **approved `TourPlanDay.doctorIds`** for a date against the **actual visits** completed that date → deviation list.
- **Frontend:** deviation section in `dcr/page.tsx` (planned vs actual + reason capture).
- **Schema:** optional `deviationReason` on the visit/DCR.
- **New/Modify:** New logic. **Feasibility:** 🟡 Medium.

### Item 12 — "Clients / People" grouping
- Covered by §2.3. Move Doctors, Stockists, Chemists, Farms under one nav group.
- **Feasibility:** 🟢 Small.

### Item 13 — Stockist / Chemist / Farm: standard fields + auto-code + territory auto-select
- **Schema (Stockist, Chemist, new Farm) — add:** `code` (auto `MGST`/`MGCT`/`MGFM`), `shopName`/`name`, `ownerName`, `contactPerson`, `phone1`, `phone2`, `email`, `address`, `gstNo`, `drugLicenseNo`, `foodLicenseNo?`.
- **Credit:** credit days/limit **not required now** → make optional/hidden in the UI.
- **Secondary order:** stockist is **auto-selected from the MR's assigned territory** — remove the manual stockist picker in secondary orders.
- **Frontend:** update stockist/chemist forms + new farm form; secondary-orders page drops the stockist selector.
- **Backend:** extend create schemas; derive stockist from rep territory in `secondary-orders.ts`.
- **New/Modify:** Modify + new (Farm). **Feasibility:** 🟡 Medium.

### Item 14 — Primary order: Free qty + MRP
- **Backend:** add `freeQty` to the primary `orders.ts` **item input** schema (the `OrderItem` column already exists).
- **Frontend (`orders/page.tsx`):** free-qty input already present; ensure it posts, and **display MRP** per product line.
- **Schema:** none. **New/Modify:** Modify. **Feasibility:** 🟢 Small.

### Item 15 — Secondary order: Free qty + MRP
- **Frontend (`secondary-orders/page.tsx`):** `freeQty` already accepted end-to-end; add **MRP display** per line.
- **Schema/Backend:** none. **Feasibility:** 🟢 Small.

### Item 17 — WhatsApp for Primary & Secondary order status
- **Schema:** unify `OrderStatus` and `SecondaryOrderStatus` to the client's flow: **Draft → Submitted → Billed → Dispatched → In Transit → Delivered** (+ Cancelled). Safe migration (no data).
- **Backend:** on each status transition, call `whatsapp.service.sendText` to the stockist/chemist with a minimal update (confirmed / dispatched / delivered).
- **Compliance flag:** ⚠️ Meta **business-initiated** messages require **pre-approved message templates** and **recipient opt-in**; per-tenant credentials already supported; PHI filter already present. This is an external dependency (template approval) outside our code.
- **New/Modify:** Modify (infra already exists). **Feasibility:** 🟡 Medium.

### Item 18 — Schemes: bulk upload
- **Frontend (`schemes/page.tsx`):** add bulk upload via `lib/excel.ts`.
- **Backend:** new `POST /schemes/bulk`; flatten the JSON `conditions`/`benefits` into spreadsheet columns for import.
- **New/Modify:** Modify. **Feasibility:** 🟡 Medium (JSON-in-Excel needs a clear column template).

### Item 19 — E-Learning (new module)
- **New models:** `Course`, `LearningContent` (PDF/PPT/video stored in existing S3/MinIO), `Question` (question bank), `QuizAttempt`/`QuizResult` (with pass score).
- **Backend:** new `routes/elearning.ts` — admin publish (per month/quarter/year), question upload, exam scoring (compare score to pass mark → pass/fail); RBAC module `elearning`.
- **Frontend:** admin publishing screen + rep learning/consumption screen + exam screen; new nav entry.
- **New/Modify:** Entirely new. **Feasibility:** 🔴 Large (self-contained; can ship independently).

### Item 20 — Targets
- **Reality check:** targets are **already functional** (`RepTarget` + `targets.ts` + `targets/page.tsx`) — not a placeholder.
- **Enhancements:** manager-facing target-setting UI, add sales-value / product-level targets, and surface targets-vs-actuals more prominently.
- **New/Modify:** Enhance. **Feasibility:** 🟢–🟡.

---

## 4. Not feasible / not recommended (as-is)

| Request | Verdict | Reason / alternative |
|---|---|---|
| Google Maps for routing | Not chosen | Not truly free (billing + per-request cost + ToS restrictions). Using **OSRM/OSM** instead. |
| In-app turn-by-turn driving nav | Not recommended | Heavy to build/maintain. **Deep-link to the device maps app** for driving; plan the route in-app. |
| Public Nominatim geocoding at scale | Caveat | Usage-policy limits; **self-host Nominatim or use an ORS free key** (ops task). |
| WhatsApp order updates | Feasible with dependency | Requires **Meta-approved templates + recipient opt-in** before go-live (external, not code). |
| Visit polymorphism (#6) | Feasible but risky | Touches DCR/RCPA/Samples/integrity; must be guarded. Recommend doing early and isolated. |

---

## 5. Suggested build order (safe sequencing)

Even though all items are equal priority, this order minimizes rework:

1. **Foundations** — auto-code service, Farm entity, Clients nav, OSRM service, bulk-upload helper.
2. **Data-model changes** — Doctor fields, Visit types (#6, isolated), RCPA fields, `Product.purchaseRate`, order-status unification.
3. **Quick wins** — Dashboard (#1), Samples (#8), Primary/Secondary Free-qty + MRP (#14/#15), Schemes bulk (#18), Targets polish (#20).
4. **Field workflow** — Tour Plan location-based + OSRM (#2), Daily Plan (#3), Coverage chemist/farm (#4).
5. **Orders & messaging** — territory auto-stockist (#13), WhatsApp status (#17).
6. **DCR & expenses** — joint effort (#10), deviation (#11), allowance + misc-via-DCR (#9).
7. **New module** — E-Learning (#19).

---

## 6. Verification approach

- `get_errors` on every changed web/API file (terminal not available in this environment).
- New Prisma migrations apply cleanly to a fresh database.
- `GET /rbac/modules` returns the new modules (farms, daily_plan, elearning).
- Manual walkthrough per item (create doctor with auto-code + bulk import; plan a location route; place an order with free-qty + MRP; RCPA own/third-party; DCR joint + deviation; E-Learning publish → exam → pass/fail).

---

## 7. Open questions for client

1. **Item #6 sequencing** — build visit-types early and isolated, defer to last, or keep doctor-only visits and add separate chemist/farm visit records (lower risk)?
2. **Expense rate table (#9)** — please provide the per-KM and designation-wise DA rates.
3. **E-Learning (#19)** — video hosting via our existing storage acceptable? Which quiz formats (MCQ only, or mixed)? Pass mark configurable per exam?
4. **Order status (#17)** — confirm the exact labels: Draft → Submitted → Billed → Dispatched → In Transit → Delivered (+ Cancelled).
5. **Auto-code prefix** — confirm default `MG` and 6-digit width (`MGDT000001`).
