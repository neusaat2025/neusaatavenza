/**
 * Leave.
 *
 *   /hr-my-leave   own leave, and requests waiting for the caller   module hr_my_leave
 *   /hr-leave      policies, holidays, balances, every request      module hr_leave
 *
 * `/hr-my-leave` is open to office staff and warehouse staff, so nothing under it
 * may show more than the caller's own leave, requests they are the current
 * approver for, or when their own team is away.
 *
 * `/hr-leave` is for company admins only, reads included, because reasons for
 * leave can be medical. For the same reason, neither the audit log nor
 * in-app notifications ever hold the kind of leave, the reason or a decision note.
 */
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest, RouteShorthandOptions } from "fastify";
import { prisma } from "../db.js";
import {
  AdjustBalance, ApplyLeave, DecideLeave, PreviewLeave, RequestQuery, RevokeLeave, TeamQuery, YearQuery,
  adjustBalance, applyForLeave, balancesFor, cancelOwnLeave, decideLeave, decideRevocation, getBalances,
  listRequests, myApprovals, myLeave, peopleToApplyFor, previewLeave, reopenLeave, requestRevocation, teamCalendar, tenantToday,
} from "../services/hr/leave.service.js";
import {
  CreateHoliday, CreatePolicy, SaveLeaveSettings, SyncHolidays, UpdateHoliday, UpdatePolicy, createHoliday, createPolicy, deleteHoliday,
  deletePolicy, getLeaveSettings, listHolidays, listPolicies, saveLeaveSettings, syncHolidays, updateHoliday, updatePolicy,
} from "../services/hr/leave-setup.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";
import { ClaimCompOff, CompOffQuery, claimCompOff, compOffApprovals, compOffSuggestions, decideCompOff, listCompOffs, myCompOffs } from "../services/hr/comp-off.service.js";
import { tellApprover, tellOthersApproved, tellOwner, type LeaveSubject } from "../services/hr/leave-notify.service.js";
import { dayLabel, dayRangeLabel } from "../lib/day-label.js";

type Request = Awaited<ReturnType<typeof decideLeave>>;
type CompOff = Awaited<ReturnType<typeof decideCompOff>>;

const range = (r: Request) => dayRangeLabel(r.startDate, r.endDate);

const aboutLeave = (tenantId: string, r: Request): LeaveSubject =>
  ({ kind: "leave", id: r.id, tenantId, ownerId: r.user.id, ownerName: r.user.name, when: range(r) });
const aboutCompOff = (tenantId: string, c: CompOff): LeaveSubject =>
  ({ kind: "comp_off", id: c.id, tenantId, ownerId: c.user.id, ownerName: c.user.name, when: `worked ${dayLabel(c.workedDate)}` });

export const hrMyLeaveRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_my_leave", "read") };
  const write = { preHandler: app.requirePermission("hr_my_leave", "write") };

  app.get("/", read, async (req) => myLeave(actorOf(req), parse(YearQuery, req.query).year));
  app.get("/preview", read, async (req) => previewLeave(actorOf(req), parse(PreviewLeave, req.query)));
  app.get("/team", read, async (req) => ({ items: await teamCalendar(actorOf(req), parse(TeamQuery, req.query)) }));
  app.get("/approvals", read, async (req) => {
    const [items, compOffs] = await Promise.all([myApprovals(actorOf(req)), compOffApprovals(actorOf(req))]);
    return { items, compOffs };
  });

  // Applying for somebody else: the service allows admins, and managers for direct reports.
  app.get("/people", write, async (req) => ({ items: await peopleToApplyFor(actorOf(req)) }));
  app.get("/people/:id/balances", write, async (req) => balancesFor(actorOf(req), idOf(req), parse(YearQuery, req.query).year));

  app.get("/comp-off", read, async (req) => ({ items: await myCompOffs(actorOf(req)) }));
  app.get("/comp-off/suggestions", read, async (req) => ({ items: await compOffSuggestions(actorOf(req)) }));
  app.post("/comp-off", write, async (req, reply) => {
    const compOff = await claimCompOff(actorOf(req), parse(ClaimCompOff, req.body));
    await audit(req, "comp_off_claimed", compOff.id, { days: compOff.days, automatic: compOff.status === "approved" }, "comp_off");
    const subject = aboutCompOff(actorOf(req).tenantId, compOff);
    if (compOff.status === "approved") tellOwner(subject, "Comp-off approved");
    else tellApprover(subject, "Comp-off request to decide");
    return reply.code(201).send({ compOff });
  });

  app.post("/requests", write, async (req, reply) => {
    const request = await applyForLeave(actorOf(req), parse(ApplyLeave, req.body));
    const { tenantId, sub } = actorOf(req);
    await audit(req, "leave_applied", request.id, { days: request.days, ...(request.user.id === sub ? {} : { forUserId: request.user.id }) }, "leave_request");
    const subject = aboutLeave(tenantId, request);
    tellApprover(subject, "Leave request to decide", { newRequest: true });
    if (request.user.id !== sub) tellOwner(subject, "Leave was requested for you");
    return reply.code(201).send({ request });
  });

  app.post("/requests/:id/cancel", write, async (req) => {
    const request = await cancelOwnLeave(actorOf(req), idOf(req));
    await audit(req, "leave_cancelled", request.id, undefined, "leave_request");
    return { request };
  });

  app.post("/requests/:id/revocation", write, async (req) => {
    const request = await requestRevocation(actorOf(req), idOf(req), parse(RevokeLeave, req.body));
    await audit(req, "leave_revocation_requested", request.id, undefined, "leave_request");
    tellApprover(aboutLeave(actorOf(req).tenantId, request), "Request to take back approved leave");
    return { request };
  });

  addDecisionRoutes(app, "/approvals", write, "approver");
};

/** The same decisions for an approver and an admin. The service checks which applies. */
function addDecisionRoutes(app: FastifyInstance, base: string, guard: RouteShorthandOptions, as: "approver" | "admin") {
  app.post(`${base}/:id/decision`, guard, async (req) => {
    const input = parse(DecideLeave, req.body);
    const request = await decideLeave(actorOf(req), idOf(req), input, as);
    await audit(req, `leave_${input.decision}`, request.id, { as }, "leave_request");
    const { tenantId, sub } = actorOf(req);
    const subject = aboutLeave(tenantId, request);
    tellOwner(subject, input.decision === "approved" ? "Leave approved" : "Leave rejected");
    if (input.decision === "approved") tellOthersApproved(subject, sub, as === "approver");
    return { request };
  });

  app.post(`${base}/revocations/:id/decision`, guard, async (req) => {
    const input = parse(DecideLeave, req.body);
    const request = await decideRevocation(actorOf(req), idOf(req), input, as);
    await audit(req, `leave_revocation_${input.decision}`, request.id, { as }, "leave_request");
    tellOwner(aboutLeave(actorOf(req).tenantId, request), input.decision === "approved" ? "Your leave was taken back" : "Your leave still stands");
    return { request };
  });

  app.post(`${base}/comp-off/:id/decision`, guard, async (req) => {
    const input = parse(DecideLeave, req.body);
    const compOff = await decideCompOff(actorOf(req), idOf(req), input, as);
    await audit(req, `comp_off_${input.decision}`, compOff.id, { as }, "comp_off");
    tellOwner(aboutCompOff(actorOf(req).tenantId, compOff), input.decision === "approved" ? "Comp-off approved" : "Comp-off rejected");
    return { compOff };
  });
}

export const hrLeaveRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: [app.requirePermission("hr_leave", "read"), requireCompanyHr("hr_leave", "read")] };
  const write = { preHandler: [app.requirePermission("hr_leave", "write"), requireCompanyHr("hr_leave", "write")] };
  const full = { preHandler: [app.requirePermission("hr_leave", "full"), requireCompanyHr("hr_leave", "full")] };
  const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

  app.get("/settings", read, async (req) => getLeaveSettings(tenantOf(req)));
  app.put("/settings", full, async (req) => {
    const settings = await saveLeaveSettings(tenantOf(req), actorOf(req).sub, parse(SaveLeaveSettings, req.body));
    await audit(req, "leave_settings_updated", tenantOf(req), undefined, "leave_settings");
    return settings;
  });

  app.get("/policies", read, async (req) => ({ items: await listPolicies(tenantOf(req)) }));
  app.post("/policies", write, async (req, reply) => {
    const policy = await createPolicy(tenantOf(req), parse(CreatePolicy, req.body));
    await audit(req, "leave_policy_created", policy.id, undefined, "leave_policy");
    return reply.code(201).send({ policy });
  });
  app.patch("/policies/:id", write, async (req) => {
    const input = parse(UpdatePolicy, req.body);
    const policy = await updatePolicy(tenantOf(req), idOf(req), input);
    await audit(req, "leave_policy_updated", policy.id, { fields: Object.keys(input) }, "leave_policy");
    return { policy };
  });
  app.delete("/policies/:id", full, async (req) => {
    await deletePolicy(tenantOf(req), idOf(req));
    await audit(req, "leave_policy_deleted", idOf(req), undefined, "leave_policy");
    return { ok: true };
  });

  app.get("/holidays", read, async (req) => {
    const year = parse(YearQuery, req.query).year ?? Number((await tenantToday(prisma, tenantOf(req))).slice(0, 4));
    return { year, items: await listHolidays(tenantOf(req), year) };
  });
  app.post("/holidays", write, async (req, reply) => {
    const holiday = await createHoliday(tenantOf(req), parse(CreateHoliday, req.body));
    await audit(req, "holiday_created", holiday.id, { date: holiday.date }, "holiday");
    return reply.code(201).send({ holiday });
  });
  app.patch("/holidays/:id", write, async (req) => {
    const input = parse(UpdateHoliday, req.body);
    const holiday = await updateHoliday(tenantOf(req), idOf(req), input);
    await audit(req, "holiday_updated", holiday.id, { fields: Object.keys(input) }, "holiday");
    return { holiday };
  });
  app.post("/holidays/sync", full, async (req) => {
    const input = parse(SyncHolidays, req.body);
    const result = await syncHolidays(tenantOf(req), input);
    if (!input.preview) {
      const { added, updated, removed } = result;
      await audit(req, "holidays_synced", String(input.year), { added, updated, removed }, "holiday");
    }
    return result;
  });
  app.delete("/holidays/:id", full, async (req) => {
    await deleteHoliday(tenantOf(req), idOf(req));
    await audit(req, "holiday_deleted", idOf(req), undefined, "holiday");
    return { ok: true };
  });

  app.get("/comp-off", read, async (req) => listCompOffs(tenantOf(req), parse(CompOffQuery, req.query)));

  app.get("/requests", read, async (req) => listRequests(tenantOf(req), parse(RequestQuery, req.query)));
  addDecisionRoutes(app, "/requests", write, "admin");
  app.post("/requests/:id/reopen", full, async (req) => {
    const request = await reopenLeave(actorOf(req), idOf(req));
    await audit(req, "leave_reopened", request.id, undefined, "leave_request");
    tellOwner(aboutLeave(tenantOf(req), request), "Your leave request is being reviewed again");
    return { request };
  });

  app.get("/balances/:id", read, async (req) => {
    const { today, year, balances } = await getBalances(tenantOf(req), idOf(req), parse(YearQuery, req.query).year);
    return { today, year, balances };
  });
  app.post("/balances/:id/adjustments", full, async (req) => {
    const input = parse(AdjustBalance, req.body);
    await adjustBalance(actorOf(req), idOf(req), input);
    await audit(req, "leave_balance_adjusted", idOf(req), { year: input.year, days: input.days }, "employee");
    const { today, year, balances } = await getBalances(tenantOf(req), idOf(req), input.year);
    return { today, year, balances };
  });
};
