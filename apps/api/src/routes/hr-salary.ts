/**
 * Salary components and salaries (Enterprise), moved from HRMS `/ctc`.
 *
 *   /hr-ctc-components   the parts a salary is made of   module hr_ctc_components
 *   /hr-compensation     everybody's salary              module hr_compensation
 *
 * Two modules, as in HRMS, because seeing salaries is more sensitive than naming
 * their parts. Both are company-wide, so every route also needs a company admin
 * or a custom HR role.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  ComponentQuery, CreateComponent, SetEmployeeCtc, UpdateComponent,
  addStandardComponents, compensationOverview, createComponent, deleteComponent, getEmployeeCtc, listComponents, setEmployeeCtc, updateComponent,
} from "../services/hr/payroll/ctc.service.js";
import { loadPaySettings } from "../services/hr/payroll/payroll-settings.service.js";
import { prisma } from "../db.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

export const hrCtcComponentRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({
    preHandler: [app.requirePermission("hr_ctc_components", level), requireCompanyHr("hr_ctc_components", level)],
  });
  const read = guard("read"), write = guard("write"), full = guard("full");

  app.get("/", read, async (req) => ({ items: await listComponents(tenantOf(req), parse(ComponentQuery, req.query).active === "true") }));
  app.post("/", write, async (req, reply) => {
    const component = await createComponent(tenantOf(req), parse(CreateComponent, req.body));
    await audit(req, "ctc_component_created", component.id, { code: component.code }, "ctc_component");
    return reply.code(201).send({ component });
  });
  app.post("/standard", write, async (req) => {
    const result = await addStandardComponents(tenantOf(req));
    await audit(req, "ctc_components_added", tenantOf(req), result, "ctc_component");
    return result;
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateComponent, req.body);
    const component = await updateComponent(tenantOf(req), idOf(req), input);
    await audit(req, "ctc_component_updated", component.id, input, "ctc_component");
    return { component };
  });
  app.delete("/:id", full, async (req) => {
    const deleted = await deleteComponent(tenantOf(req), idOf(req));
    await audit(req, "ctc_component_deleted", idOf(req), deleted, "ctc_component");
    return { ok: true };
  });
};

export const hrCompensationRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  // Salaries are never kept by a browser or anything in between.
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });
  const guard = (level: "read" | "write") => ({
    preHandler: [app.requirePermission("hr_compensation", level), requireCompanyHr("hr_compensation", level)],
  });

  app.get("/", guard("read"), async (req) => ({ items: await compensationOverview(tenantOf(req)) }));
  // With what the salary form needs to fill itself in, as the HRMS form loads it:
  // the active components and the PF and ESI rules. Salary access is enough for both.
  app.get("/:id", guard("read"), async (req) => {
    const salary = await getEmployeeCtc(tenantOf(req), idOf(req));
    const [catalogue, settings] = await Promise.all([listComponents(tenantOf(req), true), loadPaySettings(prisma, tenantOf(req))]);
    // Components paid from claims are never part of a salary.
    return { ...salary, catalogue: catalogue.filter((c) => !c.variable), rules: settings.statutory };
  });
  app.post("/:id", guard("write"), async (req) => {
    const salary = await setEmployeeCtc(actorOf(req), idOf(req), parse(SetEmployeeCtc, req.body));
    // Who and when, never how much.
    await audit(req, "employee_ctc_set", idOf(req), { effectiveFrom: salary.effectiveFrom, components: salary.components.map((c) => c.code) }, "employee_ctc");
    return salary;
  });
};
