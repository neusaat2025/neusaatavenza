import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
const { membership } = vi.hoisted(() => ({ membership: vi.fn() }));
vi.mock("../services/inventory-custody.service.js", () => ({ isWarehouseUser: membership }));
import { warehouseGuard, warehousePathAllowed } from "./warehouse.middleware.js";

beforeEach(() => { membership.mockResolvedValue(true); });
describe("warehouse default-deny boundary", () => {
  it.each(["/doctors", "/visits", "/tour-plan", "/dcr", "/orders", "/tracking", "/field-days", "/inventory/stockist", "/samples/history", "/users", "/integrations/hrms/employees", "/payroll-integration/outbox", "/expenses/bulk-approve"])('blocks %s, including direct reads and exports', async path => {
    const app = Fastify();
    app.decorateRequest("jwtVerify", async function (this: any) { this.user = { sub: "store", tenantId: "t1", role: "mr" }; });
    app.addHook("preHandler", warehouseGuard);
    app.get(`/api/v1${path}`, async () => ({ leaked: true }));
    const response = await app.inject(`/api/v1${path}`);
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe("warehouse_workspace_only");
    await app.close();
  });
  it.each(["/dashboard/warehouse", "/reports/catalogue", "/reports/jobs/job/download", "/products", "/samples/stock", "/samples/ledger", "/batches", "/inventory/company", "/inventory/expiry", "/stock-requests", "/territories/assignable", "/rbac/effective", "/notifications/count", "/account-integrity/me"])('allows the operational or personal path %s', path => {
    expect(warehousePathAllowed(path, "GET")).toBe(true);
  });
  it.each([
    "/orders/order-1/payment",
    "/orders/order-1/payments/apply-credit",
  ])('allows the dedicated warehouse payment write %s', path => {
    expect(warehousePathAllowed(path, "POST")).toBe(true);
    expect(warehousePathAllowed(path, "GET")).toBe(false);
    expect(warehousePathAllowed(path, "PATCH")).toBe(false);
  });
  it('preserves non-store workflows', async () => {
    membership.mockResolvedValue(false);
    const app = Fastify();
    app.decorateRequest("jwtVerify", async function (this: any) { this.user = { sub: "rep", tenantId: "t1", role: "mr" }; });
    app.addHook("preHandler", warehouseGuard);
    app.get('/api/v1/doctors', async () => ({ ok: true }));
    expect((await app.inject('/api/v1/doctors')).statusCode).toBe(200);
    await app.close();
  });
  it('never treats a route prefix as a privilege', () => {
    expect(warehousePathAllowed('/samples/stock-export-clients', 'GET')).toBe(false);
    expect(warehousePathAllowed('/rbac/matrix', 'PUT')).toBe(false);
    expect(warehousePathAllowed('/expenses/x/approve', 'PATCH')).toBe(false);
    expect(warehousePathAllowed('/payroll-integration/payments', 'POST')).toBe(false);
    expect(warehousePathAllowed('/payroll-integration/payments', 'GET')).toBe(false);
    expect(warehousePathAllowed('/expenses', 'GET')).toBe(false);
  });
});
