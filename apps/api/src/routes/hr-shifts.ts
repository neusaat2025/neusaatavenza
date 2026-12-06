/**
 * Shifts and overtime (Enterprise).
 *
 *   /hr-shifts        shifts, overtime rules, every claim    module hr_shifts
 *   /hr-my-overtime   own claims, and claims to decide       module hr_my_overtime
 *
 * `/hr-shifts` is company-wide, so every route also needs a company admin or a
 * custom HR role. `/hr-my-overtime` is open to office and warehouse staff: it
 * shows the caller's own claims and only the claims waiting for their decision.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  ClaimOvertime, DecideOvertime, OvertimeQuery, SaveOvertimeSettings,
  claimOvertime, decideOvertime, getOvertimeSettings, listOvertime, myOvertime, overtimeApprovals, overtimePeople, overtimeSuggestions,
  saveOvertimeSettings, type Overtime,
} from "../services/hr/overtime.service.js";
import { tellOvertimeApprover, tellOvertimeOwner, type LeaveSubject } from "../services/hr/leave-notify.service.js";
import { CreateShift, UpdateShift, createShift, deleteShift, listShifts, updateShift } from "../services/hr/shifts.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";
import { dayLabel } from "../lib/day-label.js";

const about = (tenantId: string, o: Overtime): LeaveSubject =>
  ({ kind: "overtime", id: o.id, tenantId, ownerId: o.user.id, ownerName: o.user.name, when: `worked ${dayLabel(o.workedDate)}` });

async function decide(req: FastifyRequest, as: "approver" | "hr") {
  const input = parse(DecideOvertime, req.body);
  const claim = await decideOvertime(actorOf(req), idOf(req), input, as);
  await audit(req, `overtime_${input.decision}`, claim.id, { as, level: input.level, final: claim.status !== "pending" }, "overtime");
  const subject = about(actorOf(req).tenantId, claim);
  if (claim.waitingFor) tellOvertimeApprover(subject, claim.waitingFor.id);
  else tellOvertimeOwner(subject, claim.status === "approved" ? "Overtime approved" : "Overtime rejected");
  return { claim };
}

export const hrShiftRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_shifts", level), requireCompanyHr("hr_shifts", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");
  const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

  app.get("/", read, async (req) => ({ items: await listShifts(tenantOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const shift = await createShift(tenantOf(req), parse(CreateShift, req.body));
    await audit(req, "shift_created", shift.id, { code: shift.code }, "shift");
    return reply.code(201).send({ shift });
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateShift, req.body);
    const shift = await updateShift(tenantOf(req), idOf(req), input);
    await audit(req, "shift_updated", shift.id, input, "shift");
    return { shift };
  });
  app.delete("/:id", full, async (req) => {
    await deleteShift(tenantOf(req), idOf(req));
    await audit(req, "shift_deleted", idOf(req), undefined, "shift");
    return { ok: true };
  });

  app.get("/overtime-settings", read, async (req) => ({ settings: await getOvertimeSettings(tenantOf(req)) }));
  // These decide what overtime pays and who approves it, so they need full access.
  app.get("/overtime-people", full, async (req) => ({ items: await overtimePeople(tenantOf(req)) }));
  app.put("/overtime-settings", full, async (req) => {
    const input = parse(SaveOvertimeSettings, req.body);
    const settings = await saveOvertimeSettings(actorOf(req), input);
    await audit(req, "overtime_settings_saved", tenantOf(req), input, "overtime_settings");
    return { settings };
  });

  app.get("/overtime", read, async (req) => listOvertime(tenantOf(req), parse(OvertimeQuery, req.query)));
  app.post("/overtime/:id/decision", write, async (req) => decide(req, "hr"));
};

export const hrMyOvertimeRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_my_overtime", "read") };
  const write = { preHandler: app.requirePermission("hr_my_overtime", "write") };

  app.get("/", read, async (req) => myOvertime(actorOf(req)));
  app.get("/suggestions", read, async (req) => ({ items: await overtimeSuggestions(actorOf(req)) }));
  app.get("/approvals", read, async (req) => ({ items: await overtimeApprovals(actorOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const claim = await claimOvertime(actorOf(req), parse(ClaimOvertime, req.body));
    await audit(req, "overtime_claimed", claim.id, { workedDate: claim.workedDate, overtimeHours: claim.overtimeHours, hoursVerified: claim.hoursVerified }, "overtime");
    tellOvertimeApprover(about(actorOf(req).tenantId, claim), claim.waitingFor?.id ?? null);
    return reply.code(201).send({ claim });
  });
  app.post("/:id/decision", write, async (req) => decide(req, "approver"));
};
