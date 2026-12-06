/** Client for licences and certifications (`apps/api/src/routes/hr-licences.ts`). */
import { api } from "./apiClient";

type Tone = "neutral" | "info" | "warning" | "brand" | "success" | "danger";
type Page<T> = { items: T[]; total: number; page: number; pageSize: number; today: string };
const send = (method: "POST" | "PATCH", body: object) => ({ method, body });

export type Validity = "valid" | "expiring_soon" | "expired" | "inactive";
export const VALIDITY: Validity[] = ["valid", "expiring_soon", "expired", "inactive"];
export const VALIDITY_LABEL: Record<Validity, string> = { valid: "Valid", expiring_soon: "Expiring soon", expired: "Expired", inactive: "Switched off" };
export const VALIDITY_TONE: Record<Validity, Tone> = { valid: "success", expiring_soon: "warning", expired: "danger", inactive: "neutral" };

export interface Holder { id: string; name: string; designation: string | null; employeeCode: string | null; department: string | null; employmentStatus: string | null }
export interface Licence {
  id: string; holder: Holder; licenceName: string; licenceNumber: string | null; issuingAuthority: string | null;
  issueDate: string | null; expiryDate: string; alertBeforeDays: number; isActive: boolean; validity: Validity; daysLeft: number;
  createdAt: string; updatedAt: string;
}
export interface Certification {
  id: string; holder: Holder; certificationName: string; certificationBody: string | null; credentialId: string | null;
  issueDate: string | null; expiryDate: string | null; expired: boolean; createdAt: string; updatedAt: string;
}

export const licences = {
  list: (query: { status?: string; q?: string; page: number; pageSize: number }) =>
    api<Page<Licence> & { byValidity: Record<Validity, number>; attention: Licence[] }>("/hr-licences", { query }),
  save: (id: string | null, body: object) => api<{ licence: Licence }>(id ? `/hr-licences/${id}` : "/hr-licences", send(id ? "PATCH" : "POST", body)),
  remove: (id: string) => api<{ deleted: true }>(`/hr-licences/${id}`, { method: "DELETE" }),
};
export const certifications = {
  list: (query: { status?: string; q?: string; page: number; pageSize: number }) => api<Page<Certification>>("/hr-licences/certifications", { query }),
  save: (id: string | null, body: object) =>
    api<{ certification: Certification }>(id ? `/hr-licences/certifications/${id}` : "/hr-licences/certifications", send(id ? "PATCH" : "POST", body)),
  remove: (id: string) => api<{ deleted: true }>(`/hr-licences/certifications/${id}`, { method: "DELETE" }),
};

/** "Expires in 10 days", "Expires today", "Expired 3 days ago". */
export function expiryText(daysLeft: number): string {
  if (daysLeft === 0) return "Expires today";
  if (daysLeft === 1) return "Expires tomorrow";
  if (daysLeft > 1) return `Expires in ${daysLeft} days`;
  return daysLeft === -1 ? "Expired yesterday" : `Expired ${-daysLeft} days ago`;
}
