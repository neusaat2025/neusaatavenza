/**
 * Field attendance (Enterprise): field days from the app that become attendance.
 *
 *   /hr-field-attendance   settings, field days and days to check   module hr_field_attendance
 *
 * Company-wide, so every route also needs a company admin or a custom HR role.
 * Employees and managers see field days in Travel & Attendance.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  DecideFieldDay, FieldDayQuery, ReviewQuery, SaveFieldSettings,
  decideFieldDay, getFieldSettings, listFieldDays, listFieldReviews, saveFieldSettings,
} from "../services/hr/field-attendance.service.js";
import { CheckAgain, checkRange } from "../services/hr/field-attendance-sweep.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

export const hrFieldAttendanceRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => [app.requirePermission("hr_field_attendance", level), requireCompanyHr("hr_field_attendance", level)];
  const read = { preHandler: guard("read") }, write = { preHandler: guard("write") }, full = { preHandler: guard("full") };
  const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

  app.get("/settings", read, async (req) => ({ settings: await getFieldSettings(tenantOf(req)) }));
  app.put("/settings", full, async (req) => {
    const input = parse(SaveFieldSettings, req.body);
    const settings = await saveFieldSettings(actorOf(req), input);
    await audit(req, input.enabled ? "field_attendance_on" : "field_attendance_off", tenantOf(req), { from: settings.from, shiftId: settings.shift?.id ?? null }, "field_attendance");
    return { settings };
  });

  app.get("/", read, async (req) => listFieldDays(tenantOf(req), parse(FieldDayQuery, req.query)));
  app.get("/reviews", read, async (req) => listFieldReviews(tenantOf(req), parse(ReviewQuery, req.query)));
  app.post("/:id/decision", write, async (req) => {
    const input = parse(DecideFieldDay, req.body);
    const result = await decideFieldDay(actorOf(req), idOf(req), input);
    await audit(req, `field_day_${input.decision}`, result.id, { ...result, reason: input.reason, note: input.note }, "field_attendance");
    return { result };
  });
  // It reads GPS data, so it is limited.
  app.post("/check", { ...write, config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) =>
    checkRange(tenantOf(req), parse(CheckAgain, req.body), null));
};
