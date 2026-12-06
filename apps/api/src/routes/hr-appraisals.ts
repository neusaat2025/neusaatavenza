/**
 * Appraisals (Enterprise), moved from HRMS `/appraisals`.
 *
 *   /hr-appraisals      cycles and everybody's reviews   module hr_appraisals
 *   /hr-my-appraisal    one's own review, and the ones one reviews   module hr_my_appraisal
 *
 * `/hr-appraisals` is company-wide, so every route also needs a company admin
 * or a custom HR role: read to look, write for cycles, starting reviews and the
 * HR steps, full to do the manager's step when the reviewer cannot.
 */
import type { FastifyPluginAsync } from "fastify";
import {
  ChooseReviewer, CreateCycle, CycleQuery, GoalInput, GoalUpdate, HrReview, ManagerReview, ReviewQuery, SelfReview, StartAll, StartReview, UpdateCycle,
  acknowledge, addGoal, chooseReviewer, completeReview, createCycle, deleteGoal, getMyReview, getReviewForHr, listCycles, listReviews, myAppraisals,
  sendToManager, startAll, startReview, submitManagerReview, submitSelfReview, updateCycle, updateGoal,
} from "../services/hr/appraisals.service.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

export const hrAppraisalRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_appraisals", level), requireCompanyHr("hr_appraisals", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");

  app.get("/cycles", read, async (req) => ({ items: await listCycles(actorOf(req).tenantId, parse(CycleQuery, req.query).active === "true") }));
  app.post("/cycles", write, async (req, reply) => {
    const cycle = await createCycle(actorOf(req), parse(CreateCycle, req.body));
    await audit(req, "appraisal_cycle_created", cycle.id, { name: cycle.name }, "appraisal");
    return reply.code(201).send({ cycle });
  });
  app.patch("/cycles/:id", write, async (req) => {
    const input = parse(UpdateCycle, req.body);
    const cycle = await updateCycle(actorOf(req), idOf(req), input);
    await audit(req, "appraisal_cycle_updated", cycle.id, { fields: Object.keys(input) }, "appraisal");
    return { cycle };
  });

  app.get("/reviews", read, async (req) => listReviews(actorOf(req).tenantId, parse(ReviewQuery, req.query)));
  app.get("/reviews/:id", read, async (req) => ({ review: await getReviewForHr(actorOf(req).tenantId, idOf(req)) }));
  app.post("/reviews", write, async (req, reply) => {
    const review = await startReview(actorOf(req), parse(StartReview, req.body));
    await audit(req, "appraisal_started", review.id, { userId: review.user.id, cycleId: review.cycle.id }, "appraisal");
    return reply.code(201).send({ review });
  });
  app.post("/reviews/start-all", write, async (req) => {
    const input = parse(StartAll, req.body);
    const result = await startAll(actorOf(req), input);
    await audit(req, "appraisals_started", input.cycleId, result, "appraisal");
    return result;
  });
  app.put("/reviews/:id/reviewer", write, async (req) => {
    const input = parse(ChooseReviewer, req.body);
    const review = await chooseReviewer(actorOf(req), idOf(req), input);
    await audit(req, "appraisal_reviewer_chosen", review.id, input, "appraisal");
    return { review };
  });
  app.post("/reviews/:id/send-to-manager", write, async (req) => {
    const review = await sendToManager(actorOf(req), idOf(req));
    await audit(req, "appraisal_sent_to_manager", review.id, undefined, "appraisal");
    return { review };
  });
  // When the reviewer cannot: HR with full access does the manager's step, and it is recorded.
  app.post("/reviews/:id/manager-review", full, async (req) => {
    const review = await submitManagerReview(actorOf(req), idOf(req), parse(ManagerReview, req.body), true);
    await audit(req, "appraisal_manager_review_by_hr", review.id, undefined, "appraisal");
    return { review };
  });
  app.patch("/goals/:id", full, async (req) => {
    const result = await updateGoal(actorOf(req), idOf(req), parse(GoalUpdate.pick({ managerRating: true }).required(), req.body), true);
    await audit(req, "appraisal_goal_rated_by_hr", idOf(req), undefined, "appraisal");
    return result;
  });
  app.post("/reviews/:id/complete", write, async (req) => {
    const review = await completeReview(actorOf(req), idOf(req), parse(HrReview, req.body));
    await audit(req, "appraisal_completed", review.id, undefined, "appraisal");
    return { review };
  });
};

/** The signed-in person: their own review, and the reviews they are the reviewer of. */
export const hrMyAppraisalRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const read = { preHandler: app.requirePermission("hr_my_appraisal", "read") };
  const write = { preHandler: app.requirePermission("hr_my_appraisal", "write") };

  app.get("/", read, async (req) => myAppraisals(actorOf(req)));
  app.get("/reviews/:id", read, async (req) => ({ review: await getMyReview(actorOf(req), idOf(req)) }));
  app.post("/reviews/:id/goals", write, async (req, reply) => reply.code(201).send(await addGoal(actorOf(req), idOf(req), parse(GoalInput, req.body))));
  app.patch("/goals/:id", write, async (req) => updateGoal(actorOf(req), idOf(req), parse(GoalUpdate, req.body)));
  app.delete("/goals/:id", write, async (req) => {
    await deleteGoal(actorOf(req), idOf(req));
    return { ok: true };
  });
  app.post("/reviews/:id/self-review", write, async (req) => {
    const review = await submitSelfReview(actorOf(req), idOf(req), parse(SelfReview, req.body));
    await audit(req, "appraisal_self_review_submitted", review.id, undefined, "appraisal");
    return { review };
  });
  app.post("/reviews/:id/manager-review", write, async (req) => {
    const review = await submitManagerReview(actorOf(req), idOf(req), parse(ManagerReview, req.body));
    await audit(req, "appraisal_manager_review_submitted", review.id, undefined, "appraisal");
    return { review };
  });
  app.post("/reviews/:id/acknowledge", write, async (req) => {
    const review = await acknowledge(actorOf(req), idOf(req));
    await audit(req, "appraisal_acknowledged", review.id, undefined, "appraisal");
    return { review };
  });
};
