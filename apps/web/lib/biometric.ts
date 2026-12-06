/** Client for biometric devices (`apps/api/src/routes/hr-biometric.ts`). Days are "YYYY-MM-DD", times "HH:mm". */
import { api } from "./apiClient";
import type { Person } from "./attendance";

export type ConnectionStatus = "pending" | "active" | "paused" | "revoked";
export type BatchStatus = "success" | "partial" | "failed";
export type Direction = "in" | "out" | "unknown";
export interface SyncKey { id: string; name: string; prefix: string; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
export interface Connection {
  id: string; code: string; name: string; location: string | null; status: ConnectionStatus;
  lastSeenAt: string | null; lastPunchAt: string | null; hostName: string | null; agentVersion: string | null;
  mappings: number; unmappedCodes: number; keys: SyncKey[];
}
export interface Mapping { id: string; code: string; user: Omit<Person, "employeeCode"> & { employeeCode: string | null }; fromDate: string; toDate: string | null }
export interface UnmappedCode { code: string; punches: number; firstDay: string; lastDay: string }
export interface MappingInput { code: string; userId?: string; employeeCode?: string; fromDate: string }
export interface MappingResult {
  saved: number; ready: number; problems: Array<{ row: number; message: string }>;
  applied: { punches: number; daysSaved: number; daysForReview: number; daysKept: number } | null;
}
export interface Review { id: string; date: string; reason: string; user: Person; punches: Array<{ date: string; time: string; direction: Direction }> }
export interface Batch {
  id: string; connectionName: string; status: BatchStatus; hostName: string | null; agentVersion: string | null;
  received: number; added: number; updated: number; unchanged: number; daysSaved: number; daysForReview: number; daysKept: number;
  unmappedCodes: string[]; rejected: Array<{ sourceRecordId: string | null; reason: string }>; error: string | null; createdAt: string;
}
export interface BatchPunch {
  id: string; code: string; person: string | null; date: string; time: string; day: string; direction: Direction; deviceName: string | null; corrections: number;
}

type Paged<T> = { total: number; page: number; pageSize: number; items: T[] };
const base = "/hr-biometric";
const post = (body: object = {}) => ({ method: "POST" as const, body });
const patch = (body: object) => ({ method: "PATCH" as const, body });

export const biometric = {
  connections: () => api<{ items: Connection[] }>(`${base}/connections`),
  addConnection: (body: object) => api<{ connection: Connection }>(`${base}/connections`, post(body)),
  setStatus: (id: string, status: ConnectionStatus) => api(`${base}/connections/${id}`, patch({ status })),
  addKey: (id: string, body: object) => api<{ key: string }>(`${base}/connections/${id}/keys`, post(body)),
  revokeKey: (id: string) => api(`${base}/keys/${id}/revoke`, post()),
  people: () => api<{ items: Person[] }>(`${base}/people`),
  mappings: (id: string) => api<{ items: Mapping[]; unmapped: UnmappedCode[] }>(`${base}/connections/${id}/mappings`),
  saveMappings: (id: string, mappings: MappingInput[], preview: boolean) => api<MappingResult>(`${base}/connections/${id}/mappings`, post({ mappings, preview })),
  endMapping: (id: string, toDate: string) => api(`${base}/mappings/${id}`, patch({ toDate })),
  deleteMapping: (id: string) => api(`${base}/mappings/${id}`, { method: "DELETE" }),
  reviews: (page: number) => api<Paged<Review>>(`${base}/reviews`, { query: { page, pageSize: 25 } }),
  usePunches: (userId: string, date: string) => api(`${base}/use-punches`, post({ userId, date })),
  batches: (query: { status?: string; page: number }) =>
    api<Paged<Batch> & { last30Days: Record<BatchStatus, number> }>(`${base}/batches`, { query: { ...query, pageSize: 25 } }),
  batch: (id: string) => api<{ batch: Batch; punches: BatchPunch[] }>(`${base}/batches/${id}`),
};

export const CONNECTION_LABEL: Record<ConnectionStatus, string> = { pending: "Not on yet", active: "On", paused: "Paused", revoked: "Revoked" };
export const CONNECTION_TONE = { pending: "warning", active: "success", paused: "neutral", revoked: "danger" } as const;
export const BATCH_LABEL: Record<BatchStatus, string> = { success: "Saved", partial: "Needs attention", failed: "Failed" };
export const BATCH_TONE = { success: "success", partial: "warning", failed: "danger" } as const;
export const DIRECTION_LABEL: Record<Direction, string> = { in: "In", out: "Out", unknown: "Not given" };

export const dateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "Never";
/** The agent runs every 10 minutes, so an hour of silence is worth checking. */
export const isQuiet = (c: Pick<Connection, "status" | "lastSeenAt">, now = Date.now()) =>
  c.status === "active" && (!c.lastSeenAt || now - Date.parse(c.lastSeenAt) > 60 * 60_000);

/** One CSV line at a time, with quoted values. Everything stays text, so "0007" keeps its zeroes. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], value = "", quoted = false;
  const endValue = () => { row.push(value.trim()); value = ""; };
  const endRow = () => { endValue(); if (row.some(Boolean)) rows.push(row); row = []; };
  const clean = text.replace(/^﻿/, "");
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (quoted) {
      if (c !== '"') value += c;
      else if (clean[i + 1] === '"') { value += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") endValue();
    else if (c === "\n") endRow();
    else if (c !== "\r") value += c;
  }
  if (quoted) throw new Error("A quoted value in the file is not closed.");
  endRow();
  return rows;
}

export const CSV_HEADERS = ["Device code", "Employee code", "First day"];

/** Reads a device-code file. Throws a message that can be shown as it is. */
export function readMappingCsv(text: string): MappingInput[] {
  const [head, ...rows] = csvRows(text);
  const at = CSV_HEADERS.map((h) => head?.findIndex((x) => x.toLowerCase() === h.toLowerCase()) ?? -1);
  if (at.some((i) => i < 0)) throw new Error(`The first row must have these headings: ${CSV_HEADERS.join(", ")}.`);
  if (!rows.length) throw new Error("The file has no rows.");
  if (rows.length > 1000) throw new Error("Use up to 1,000 rows in a file.");
  return rows.map((r, i) => {
    const [code, employeeCode, fromDate] = at.map((n) => r[n] ?? "") as [string, string, string];
    if (!code || !employeeCode) throw new Error(`Row ${i + 2}: enter both codes.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) throw new Error(`Row ${i + 2}: write the first day as YYYY-MM-DD, for example 2026-12-01.`);
    return { code, employeeCode, fromDate };
  });
}
