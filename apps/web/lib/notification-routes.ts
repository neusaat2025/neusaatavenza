import type { AlertItem } from "@/lib/api";

/** Resolve an inbox row to a page that exists in the web application. */
export function notificationHref(alert: AlertItem): string {
  // `/alerts` is an API collection, not an application page. Older
  // device-integrity notifications stored it as a destination and opened the
  // Next.js 404 page. Their actionable home is the Field Days review screen.
  if (alert.deepLink === "/alerts") return "/field-days";
  if (alert.deepLink) return alert.deepLink;

  const type = alert.type ?? "";
  if (type.startsWith("hrms.payroll.settlement.")) {
    return `/payroll-status?request=${encodeURIComponent(alert.entityId ?? "")}`;
  }
  if (type.startsWith("hrms.payroll.expense.")) return "/expenses";
  if (type.startsWith("hrms.payroll.")) return "/settings/integrations/payroll";
  if (type === "stock_request") {
    return `/stock-requests?request=${encodeURIComponent(alert.entityId ?? "")}`;
  }
  if (type === "primary_order") {
    return `/orders?order=${encodeURIComponent(alert.entityId ?? "")}`;
  }
  if (type === "client_change") {
    return `/client-approvals?request=${encodeURIComponent(alert.entityId ?? "")}`;
  }
  if (type.startsWith("tour_plan.")) return "/tour-plan";
  if (type === "dcr.pending") return "/dcr";
  if (type === "rep.idle") return "/live";
  if (type === "product.lowstock") return "/inventory";
  if (type === "location_review") return "/compliance";
  if (type === "access_review_escalated") return "/access-reviews";
  return "/dashboard";
}
