import ExcelJS from 'exceljs';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../db.js';
import type { AuthContext } from '../../lib/access-control.js';
import { checkTargetArchive } from '../sales-target-workbook.js';
import { authorizeClaimAdministrator } from './travel-claim-settings.js';
import { dateOnly, sourceHash } from './source-contract.js';
import { fareOn } from './travel-claim-route-days.js';
import { routeFareToday } from './route-fares.js';

export const ROUTE_FARE_FILE_LIMIT = 5 * 1024 * 1024;
const MAX_ROUTES = 5000;
const SHEET = 'Route fares';
const HEADERS = ['Headquarter', 'Route', 'Current fare (INR)', 'New fare (INR)', 'Start date', 'Route ID (do not edit)'];
const WRONG_FILE = 'Use the .xlsx template downloaded from Route fares. This file is a different one, has extra columns, or cannot be read';
const fail = (message: string, statusCode = 422) => Object.assign(new Error(message), { statusCode });
const day = (value: Date) => value.toISOString().slice(0, 10);

type Db = Prisma.TransactionClient;
type FileRow = { row: number; headquarter: string; route: string; routeId: string; fare: ExcelJS.CellValue; start: ExcelJS.CellValue };
export type FareChange = { row: number; routeId: string; headquarter: string; route: string; before: string | null; amount: string; effectiveFrom: string };
export type FareProblem = { row: number; route: string; message: string };

/** Only Routes under an active Headquarter: the ones the Route fares screen lists. */
async function activeRoutes(db: Db, tenantId: string) {
  const units = await db.orgUnit.findMany({ where: { tenantId, isActive: true, type: { in: ['hq', 'zone'] } }, select: { id: true, name: true, type: true, parentId: true }, orderBy: { name: 'asc' } });
  const headquarters = units.filter(u => u.type === 'hq');
  return { headquarters, routes: headquarters.flatMap(hq => units.filter(u => u.type === 'zone' && u.parentId === hq.id).map(r => ({ id: r.id, name: r.name, headquarterId: hq.id, headquarter: hq.name }))) };
}
async function activeFares(db: Db, tenantId: string) {
  const rows = await db.routeFare.findMany({ where: { tenantId, voidedAt: null }, select: { id: true, orgUnitId: true, amount: true, effectiveFrom: true } });
  return rows.map(r => ({ id: r.id, routeId: r.orgUnitId, amount: r.amount.toFixed(2), effectiveFrom: day(r.effectiveFrom) }));
}

export async function routeFareTemplate(actor: AuthContext, headquarterId?: string) {
  await authorizeClaimAdministrator(actor);
  const [{ headquarters, routes: all }, fares, today] = await Promise.all([activeRoutes(prisma, actor.tenantId), activeFares(prisma, actor.tenantId), routeFareToday(actor.tenantId)]);
  if (headquarterId && !headquarters.some(h => h.id === headquarterId)) throw fail('Headquarter not found', 404);
  const routes = headquarterId ? all.filter(r => r.headquarterId === headquarterId) : all;
  if (!routes.length) throw fail('There are no Routes to download. Add them in the Org Chart first');
  if (routes.length > MAX_ROUTES) throw fail(`One file holds up to ${MAX_ROUTES} Routes. Select a Headquarter and download its template`);

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [{ width: 28 }, { width: 32 }, { width: 20 }, { width: 18 }, { width: 16 }, { width: 30 }];
  sheet.addRow(HEADERS).eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF007F80' } };
  });
  for (const route of routes) {
    const current = fareOn(fares, route.id, today);
    const row = sheet.addRow([route.headquarter, route.name, current ? Number(current.amount) : 'No fare', null, null, route.id]);
    row.getCell(3).numFmt = '#,##0.00';
    row.getCell(6).font = { color: { argb: 'FF888888' } };
    for (const column of [4, 5]) {
      const cell = row.getCell(column);
      cell.protection = { locked: false };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF4FF' } };
    }
    row.getCell(4).numFmt = '#,##0.00';
    row.getCell(4).dataValidation = { type: 'decimal', operator: 'between', formulae: [0, 9999999], allowBlank: true, showErrorMessage: true, errorTitle: 'Invalid fare', error: 'Enter a number from 0 to 9999999. Leave it empty to keep the current fare.' };
    // The month is spelled out so 01/02 can't be read two ways.
    row.getCell(5).numFmt = 'dd-mmm-yyyy';
    row.getCell(5).dataValidation = { type: 'date', operator: 'greaterThan', formulae: [new Date('2000-01-01')], allowBlank: true, showErrorMessage: true, errorTitle: 'Invalid date', error: 'Enter a date. Leave it empty to use the start date chosen on the upload screen.' };
  }
  sheet.autoFilter = { from: 'A1', to: `F${routes.length + 1}` };
  // An editing aid only; the upload checks every row against the live Routes.
  await sheet.protect(randomBytes(16).toString('hex'), { spinCount: 1000, selectLockedCells: true, selectUnlockedCells: true, autoFilter: true });
  const how = workbook.addWorksheet('How to use');
  how.columns = [{ width: 110 }];
  how.addRows([
    ['Fill in only the two blue columns, New fare and Start date, then upload this file on the Route fares screen.'],
    ['Leave New fare empty to keep a Route as it is.'],
    ['Leave Start date empty to use the start date you choose when uploading.'],
    ['Enter 0 to end a fare from the start date.'],
    ['Only the Routes listed here can be updated. To add a Route, use the Org Chart and download a new template.'],
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const text = (value: ExcelJS.CellValue): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object' && 'richText' in value) return value.richText.map(r => r.text).join('').trim();
  return typeof value === 'object' ? '' : String(value).trim();
};
const blank = (value: ExcelJS.CellValue) => value === null || value === undefined || (typeof value === 'string' && !value.trim());

async function readFile(file: Buffer): Promise<FileRow[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    checkTargetArchive(file, { maxRow: MAX_ROUTES + 1, columns: /^[A-F]$/, extraParts: /^xl\/printerSettings\/[^/]+\.bin$/ });
    await workbook.xlsx.load(file as unknown as ExcelJS.Buffer);
  } catch { throw fail(WRONG_FILE); }
  const sheet = workbook.getWorksheet(SHEET);
  if (!sheet || HEADERS.some((header, i) => text(sheet.getCell(1, i + 1).value) !== header)) throw fail(WRONG_FILE);
  const rows: FileRow[] = [];
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    const [headquarter, route, , fare, start, routeId] = [1, 2, 3, 4, 5, 6].map(c => row.getCell(c).value) as ExcelJS.CellValue[];
    // An untouched row means "keep this Route as it is".
    if (blank(fare) && blank(start)) return;
    rows.push({ row: number, headquarter: text(headquarter), route: text(route), routeId: text(routeId), fare, start });
  });
  return rows;
}

function readAmount(value: ExcelJS.CellValue): string | null {
  const typed = typeof value === 'number' ? String(value) : text(value);
  return /^\d{1,7}(\.\d{1,2})?$/.test(typed) ? Number(typed).toFixed(2) : null;
}
function readDate(value: ExcelJS.CellValue): string | null {
  let typed = value instanceof Date ? (Number.isFinite(+value) ? day(value) : '') : text(value);
  // Text dates are day first, as written in India.
  const local = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(typed);
  if (local) typed = `${local[3]}-${local[2]!.padStart(2, '0')}-${local[1]!.padStart(2, '0')}`;
  return dateOnly.safeParse(typed).success && typed >= '2000-01-01' && typed <= '2099-12-31' ? typed : null;
}

async function evaluate(db: Db, tenantId: string, rows: FileRow[], defaultStart: string) {
  const [{ routes }, fares] = await Promise.all([activeRoutes(db, tenantId), activeFares(db, tenantId)]);
  const byId = new Map(routes.map(r => [r.id, r]));
  const problems: FareProblem[] = [], valid: FareChange[] = [];
  for (const item of rows) {
    const problem = (message: string) => problems.push({ row: item.row, route: item.route || 'Unnamed', message });
    const route = byId.get(item.routeId);
    if (!route) { problem('This is not an active Route in your organization. New Routes are not created here; add them in the Org Chart'); continue; }
    if (route.name.trim() !== item.route || route.headquarter.trim() !== item.headquarter) { problem('The Headquarter or Route name does not match this Route. Download a new template'); continue; }
    if (blank(item.fare)) { problem('Enter the new fare, or clear the start date to keep this Route as it is'); continue; }
    const amount = readAmount(item.fare);
    if (amount === null) { problem('Enter the new fare as a number from 0 to 9999999 with up to 2 decimals, not a formula'); continue; }
    const effectiveFrom = blank(item.start) ? defaultStart : readDate(item.start);
    if (!effectiveFrom) { problem('Enter the start date as a date, for example 01-Jan-2027'); continue; }
    valid.push({ row: item.row, routeId: route.id, headquarter: route.headquarter, route: route.name, before: fareOn(fares, route.id, effectiveFrom)?.amount ?? null, amount, effectiveFrom });
  }
  const key = (c: FareChange) => `${c.routeId}|${c.effectiveFrom}`, seen = new Map<string, number>();
  for (const change of valid) seen.set(key(change), (seen.get(key(change)) ?? 0) + 1);
  const changes: FareChange[] = [];
  let unchanged = 0;
  for (const change of valid) {
    if (seen.get(key(change))! > 1) problems.push({ row: change.row, route: change.route, message: 'This Route is in the file more than once for the same start date' });
    else if ((change.before ?? '0.00') === change.amount) unchanged++;
    else changes.push(change);
  }
  problems.sort((a, b) => a.row - b.row);
  // Covers what is replaced as well as what is saved, so a fare edited after the check forces a new one.
  return { changes, unchanged, problems, previewHash: sourceHash(changes) };
}

const startField = z.object({ effectiveFrom: dateOnly });
const commitFields = startField.extend({ reason: z.string().trim().min(10).max(1000), previewHash: z.string().regex(/^[a-f0-9]{64}$/) });
function fields<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw fail('Choose a start date, check the file, and enter a reason of at least 10 characters', 400);
  return parsed.data;
}

export async function checkRouteFareImport(actor: AuthContext, file: Buffer, input: unknown) {
  await authorizeClaimAdministrator(actor);
  const { effectiveFrom } = fields(startField, input);
  return evaluate(prisma, actor.tenantId, await readFile(file), effectiveFrom);
}

/** Saves the valid rows of a checked file in one step; rows with problems are left out. */
export async function commitRouteFareImport(actor: AuthContext, file: Buffer, input: unknown) {
  await authorizeClaimAdministrator(actor);
  const { effectiveFrom, reason, previewHash } = fields(commitFields, input), tenantId = actor.tenantId;
  const rows = await readFile(file);
  return prisma.$transaction(async tx => {
    // The same row lock as a single save, in one order so two uploads can't deadlock.
    await tx.$queryRaw`SELECT id FROM "OrgUnit" WHERE "tenantId"=${tenantId} AND id = ANY(${[...new Set(rows.map(r => r.routeId))]}::text[]) ORDER BY id FOR UPDATE`;
    const { changes, unchanged, problems, previewHash: current } = await evaluate(tx, tenantId, rows, effectiveFrom);
    if (current !== previewHash) throw fail('Routes or fares changed after this file was checked. Check the file again', 409);
    if (!changes.length) throw fail('There are no new fares to save in this file');
    const wanted = new Set(changes.map(c => `${c.routeId}|${c.effectiveFrom}`));
    const replaced = (await activeFares(tx, tenantId)).filter(f => wanted.has(`${f.routeId}|${f.effectiveFrom}`));
    if (replaced.length) await tx.routeFare.updateMany({ where: { tenantId, id: { in: replaced.map(f => f.id) } }, data: { voidedAt: new Date() } });
    const saved = await tx.routeFare.createManyAndReturn({ data: changes.map(c => ({ tenantId, orgUnitId: c.routeId, amount: c.amount, effectiveFrom: new Date(c.effectiveFrom), reason, createdById: actor.sub })), select: { id: true, orgUnitId: true, effectiveFrom: true } });
    const savedIds = new Map(saved.map(s => [`${s.orgUnitId}|${day(s.effectiveFrom)}`, s.id]));
    const replacedBy = new Map(replaced.map(f => [`${f.routeId}|${f.effectiveFrom}`, f]));
    await tx.auditLog.createMany({ data: changes.map(c => {
      const at = `${c.routeId}|${c.effectiveFrom}`, old = replacedBy.get(at);
      return { tenantId, userId: actor.sub, action: 'route_fare.saved', entityType: 'org_unit', entityId: c.routeId, diff: { route: c.route, replaced: old ? { id: old.id, amount: old.amount } : null, fareId: savedIds.get(at) ?? null, amount: c.amount, effectiveFrom: c.effectiveFrom, reason, source: 'excel' } };
    }) });
    return { saved: changes.length, unchanged, skipped: problems.length };
  }, { timeout: 30_000 });
}
