/**
 * Offers, onboarding and exits (Enterprise), moved from HRMS `/offers`,
 * `/onboarding` and `/offboarding`, each its own module as in HRMS:
 *
 *   /hr-offers        offer letters        module hr_offers
 *   /hr-onboarding    new joiners          module hr_onboarding
 *   /hr-offboarding   exits                module hr_offboarding
 *
 * Company-wide, so every route also needs a company admin or a custom HR role:
 * read to look, write for the work, full to revoke an offer, cancel a record,
 * or complete an exit (which ends the employment). Each serves `/options`
 * (departments and a people search) for its own forms.
 */
import type { FastifyPluginAsync } from "fastify";
import {
  CreateOffer, OfferQuery, OfferResponse, UpdateOffer, createOffer, expireOffer, getOffer, listOffers, recordResponse, revokeOffer, sendOffer, updateOffer,
} from "../services/hr/offers.service.js";
import {
  CreateOnboarding, OnboardingQuery, UpdateOnboarding, advanceOnboarding, cancelOnboarding, createOnboarding, getOnboarding, listOnboarding, updateOnboarding,
} from "../services/hr/onboarding.service.js";
import {
  ExitInterview, Initiate, OffboardingQuery, UpdateOffboarding, cancelOffboarding, completeOffboarding, getOffboarding, initiateOffboarding,
  listOffboarding, saveExitInterview, updateOffboarding,
} from "../services/hr/offboarding.service.js";
import { OptionsQuery, lifecycleOptions } from "../services/hr/lifecycle-options.js";
import { actorOf, audit, handleError, idOf, parse, requireCompanyHr } from "./hr.js";

function guards(app: Parameters<FastifyPluginAsync>[0], module: "hr_offers" | "hr_onboarding" | "hr_offboarding") {
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission(module, level), requireCompanyHr(module, level)] });
  return { read: guard("read"), write: guard("write"), full: guard("full") };
}

export const hrOfferRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const { read, write, full } = guards(app, "hr_offers");

  app.get("/", read, async (req) => listOffers(actorOf(req).tenantId, parse(OfferQuery, req.query)));
  // Departments and people for the form, so this HR role alone is enough.
  app.get("/options", read, async (req) => { const q = parse(OptionsQuery, req.query); return lifecycleOptions(actorOf(req).tenantId, q.q, q.employed === "true"); });
  app.get("/:id", read, async (req) => ({ offer: await getOffer(actorOf(req).tenantId, idOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const offer = await createOffer(actorOf(req), parse(CreateOffer, req.body));
    await audit(req, "offer_created", offer.id, { applicationId: offer.application?.id ?? null }, "offer");
    return reply.code(201).send({ offer });
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateOffer, req.body);
    const offer = await updateOffer(actorOf(req), idOf(req), input);
    await audit(req, "offer_updated", offer.id, { fields: Object.keys(input) }, "offer");
    return { offer };
  });
  app.post("/:id/send", write, async (req) => {
    const offer = await sendOffer(actorOf(req), idOf(req));
    await audit(req, "offer_sent", offer.id, undefined, "offer");
    return { offer };
  });
  app.post("/:id/response", write, async (req) => {
    const { response } = parse(OfferResponse, req.body);
    const offer = await recordResponse(actorOf(req), idOf(req), response);
    await audit(req, `offer_${response}`, offer.id, undefined, "offer");
    return { offer };
  });
  app.post("/:id/expire", write, async (req) => {
    const offer = await expireOffer(actorOf(req), idOf(req));
    await audit(req, "offer_expired", offer.id, undefined, "offer");
    return { offer };
  });
  app.post("/:id/revoke", full, async (req) => {
    const offer = await revokeOffer(actorOf(req), idOf(req));
    await audit(req, "offer_revoked", offer.id, undefined, "offer");
    return { offer };
  });
};

export const hrOnboardingRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const { read, write, full } = guards(app, "hr_onboarding");

  app.get("/", read, async (req) => listOnboarding(actorOf(req).tenantId, parse(OnboardingQuery, req.query)));
  // Departments and people for the form, so this HR role alone is enough.
  app.get("/options", read, async (req) => { const q = parse(OptionsQuery, req.query); return lifecycleOptions(actorOf(req).tenantId, q.q, q.employed === "true"); });
  app.get("/:id", read, async (req) => ({ onboarding: await getOnboarding(actorOf(req).tenantId, idOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const onboarding = await createOnboarding(actorOf(req), parse(CreateOnboarding, req.body));
    await audit(req, "onboarding_created", onboarding.id, undefined, "onboarding");
    return reply.code(201).send({ onboarding });
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateOnboarding, req.body);
    const onboarding = await updateOnboarding(actorOf(req), idOf(req), input);
    await audit(req, "onboarding_updated", onboarding.id, { fields: Object.keys(input) }, "onboarding");
    return { onboarding };
  });
  app.post("/:id/advance", write, async (req) => {
    const onboarding = await advanceOnboarding(actorOf(req), idOf(req));
    await audit(req, "onboarding_advanced", onboarding.id, { stage: onboarding.stage }, "onboarding");
    return { onboarding };
  });
  app.post("/:id/cancel", full, async (req) => {
    const onboarding = await cancelOnboarding(actorOf(req), idOf(req));
    await audit(req, "onboarding_cancelled", onboarding.id, undefined, "onboarding");
    return { onboarding };
  });
};

export const hrOffboardingRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  const { read, write, full } = guards(app, "hr_offboarding");

  app.get("/", read, async (req) => listOffboarding(actorOf(req).tenantId, parse(OffboardingQuery, req.query)));
  // Departments and people for the form, so this HR role alone is enough.
  app.get("/options", read, async (req) => { const q = parse(OptionsQuery, req.query); return lifecycleOptions(actorOf(req).tenantId, q.q, q.employed === "true"); });
  app.get("/:id", read, async (req) => ({ offboarding: await getOffboarding(actorOf(req).tenantId, idOf(req)) }));
  app.post("/", write, async (req, reply) => {
    const offboarding = await initiateOffboarding(actorOf(req), parse(Initiate, req.body));
    await audit(req, "offboarding_initiated", offboarding.id, { userId: offboarding.employee.id, exitType: offboarding.exitType }, "offboarding");
    return reply.code(201).send({ offboarding });
  });
  app.patch("/:id", write, async (req) => {
    const input = parse(UpdateOffboarding, req.body);
    const offboarding = await updateOffboarding(actorOf(req), idOf(req), input);
    await audit(req, "offboarding_updated", offboarding.id, { fields: Object.keys(input) }, "offboarding");
    return { offboarding };
  });
  app.put("/:id/exit-interview", write, async (req) => {
    const offboarding = await saveExitInterview(actorOf(req), idOf(req), parse(ExitInterview, req.body));
    await audit(req, "exit_interview_saved", offboarding.id, undefined, "offboarding");
    return { offboarding };
  });
  // Ends the employment, so full access.
  app.post("/:id/complete", full, async (req) => {
    const result = await completeOffboarding(actorOf(req), idOf(req));
    await audit(req, "offboarding_completed", result.offboarding.id, { userId: result.offboarding.employee.id }, "offboarding");
    await audit(req, "employee_status_changed", result.offboarding.employee.id, { via: "offboarding", result: result.employment }, "employee");
    return result;
  });
  app.post("/:id/cancel", full, async (req) => {
    const offboarding = await cancelOffboarding(actorOf(req), idOf(req));
    await audit(req, "offboarding_cancelled", offboarding.id, undefined, "offboarding");
    return { offboarding };
  });
};
