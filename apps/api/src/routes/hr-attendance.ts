/**
 * Basic attendance.
 *
 *   /hr-attendance      the day register, month summary, marking and upload   module hr_attendance
 *   /hr-my-attendance   the signed-in person's own days                      module hr_my_attendance
 *
 * `/hr-attendance` is scoped in the service: company admins see everyone,
 * anyone else the people below them in the reporting line. Read sees, write
 * marks a day or uploads a file, full edits or deletes a saved day (as in HRMS).
 *
 * `/hr-my-attendance` is open to office and warehouse staff, so it shows only
 * the caller's own days.
 */
import type { FastifyPluginAsync } from "fastify";
import {
  DayQuery, EditDay, MarkDay, MonthQuery, MyMonthQuery, RangeQuery, UploadDays,
  dayRegister, deleteDay, editDay, markDay, monthSummary, myMonth, templateData, uploadDays,
} from "../services/hr/attendance.service.js";
import { actorOf, audit, handleError, idOf, parse } from "./hr.js";

export const hrAttendanceRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_attendance", "read") };
  const write = { preHandler: app.requirePermission("hr_attendance", "write") };
  const full = { preHandler: app.requirePermission("hr_attendance", "full") };

  app.get("/day", read, async (req) => dayRegister(actorOf(req), parse(DayQuery, req.query)));
  app.get("/month", read, async (req) => monthSummary(actorOf(req), parse(MonthQuery, req.query)));
  app.get("/template", write, async (req) => templateData(actorOf(req), parse(RangeQuery, req.query)));

  app.post("/", write, async (req, reply) => {
    const { record, replaced } = await markDay(actorOf(req), parse(MarkDay, req.body));
    await audit(req, replaced ? "attendance_updated" : "attendance_marked", record.id, { userId: record.userId, date: record.date, status: record.status }, "attendance");
    return reply.code(replaced ? 200 : 201).send({ record, replaced });
  });
  app.patch("/:id", full, async (req) => {
    const record = await editDay(actorOf(req), idOf(req), parse(EditDay, req.body));
    await audit(req, "attendance_updated", record.id, { userId: record.userId, date: record.date, status: record.status }, "attendance");
    return { record };
  });
  app.delete("/:id", full, async (req) => {
    const gone = await deleteDay(actorOf(req), idOf(req));
    await audit(req, "attendance_deleted", idOf(req), gone, "attendance");
    return { ok: true };
  });
  app.post("/upload", write, async (req) => {
    const input = parse(UploadDays, req.body);
    const result = await uploadDays(actorOf(req), input);
    if (!input.preview) {
      const { added, updated, unchanged } = result;
      await audit(req, "attendance_uploaded", actorOf(req).tenantId, { added, updated, unchanged }, "attendance");
    }
    return result;
  });
};

export const hrMyAttendanceRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_my_attendance", "read") };
  app.get("/", read, async (req) => myMonth(actorOf(req), parse(MyMonthQuery, req.query)));
};
