/**
 * Income tax (Enterprise), moved from HRMS `/tax`.
 *
 *   /hr-tax      tax settings, and everybody's declarations   module hr_tax
 *   /hr-my-tax   the signed-in person's declarations          module hr_my_tax
 *
 * `/hr-tax` is company-wide, so every route also needs a company admin or a
 * custom HR role: read to look, write to verify declarations and review proofs,
 * full to change the tax settings (HRMS "tax_regime" edit). Choosing the
 * approver is for admins. Amounts are never put in the audit log.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  CreateFinancialYear, CreateRegime, DeclarationInput, DeclarationQuery, DeclarationUpdate, ProofInput, ProofReview, SaveTaxApproval,
  UpdateFinancialYear, UpdateRegime, VerifyDeclaration,
  activateFinancialYear, activeConfig, addProof, createDeclaration, createFinancialYear, createRegime, deleteDeclaration, getDeclaration,
  getRegime, getTaxApproval, listDeclarations, listFinancialYears, listProofs, regimesOfYear, reviewProof, saveTaxApproval, submitDeclaration,
  taxChangelog, updateDeclaration, updateFinancialYear, updateRegime, verifyDeclaration,
} from "../services/hr/payroll/tax.service.js";
import { actorOf, audit, handleError, idOf, parse, requireAdmin, requireCompanyHr } from "./hr.js";

const tenantOf = (req: FastifyRequest) => actorOf(req).tenantId;

export const hrTaxRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });
  const guard = (level: "read" | "write" | "full") => ({ preHandler: [app.requirePermission("hr_tax", level), requireCompanyHr("hr_tax", level)] });
  const read = guard("read"), write = guard("write"), full = guard("full");

  app.get("/financial-years", read, async (req) => ({ items: await listFinancialYears(tenantOf(req)) }));
  app.post("/financial-years", full, async (req, reply) => reply.code(201).send({ financialYear: await createFinancialYear(actorOf(req), parse(CreateFinancialYear, req.body)) }));
  app.patch("/financial-years/:id", full, async (req) => ({ financialYear: await updateFinancialYear(actorOf(req), idOf(req), parse(UpdateFinancialYear, req.body)) }));
  app.post("/financial-years/:id/activate", full, async (req) => {
    const fy = await activateFinancialYear(actorOf(req), idOf(req));
    await audit(req, "tax_year_activated", fy.id, { code: fy.code }, "tax");
    return { financialYear: fy };
  });
  app.get("/financial-years/:id/regimes", read, async (req) => regimesOfYear(tenantOf(req), idOf(req)));
  app.get("/active-config", read, async (req) => activeConfig(tenantOf(req)));

  app.post("/regimes", full, async (req, reply) => {
    const regime = await createRegime(actorOf(req), parse(CreateRegime, req.body));
    await audit(req, "tax_regime_created", regime.id, { regime: regime.regime }, "tax");
    return reply.code(201).send({ regime });
  });
  app.get("/regimes/:id", read, async (req) => ({ regime: await getRegime(tenantOf(req), idOf(req)) }));
  app.patch("/regimes/:id", full, async (req) => {
    const input = parse(UpdateRegime, req.body);
    const regime = await updateRegime(actorOf(req), idOf(req), input);
    await audit(req, "tax_regime_updated", regime.id, { fields: Object.keys(input) }, "tax");
    return { regime };
  });
  app.get("/changelog", read, async (req) => ({ items: await taxChangelog(tenantOf(req)) }));

  app.get("/approval", read, async (req) => getTaxApproval(actorOf(req)));
  app.put("/approval", { preHandler: [...guard("full").preHandler, requireAdmin] }, async (req) => {
    const input = parse(SaveTaxApproval, req.body);
    const saved = await saveTaxApproval(actorOf(req), input);
    await audit(req, "tax_approver_saved", tenantOf(req), input, "tax");
    return saved;
  });

  app.get("/declarations", read, async (req) => listDeclarations(actorOf(req), parse(DeclarationQuery, req.query), false));
  app.get("/declarations/:id", read, async (req) => ({ declaration: await getDeclaration(actorOf(req), idOf(req), false) }));
  app.patch("/declarations/:id", full, async (req) => {
    const input = parse(DeclarationUpdate, req.body);
    const declaration = await updateDeclaration(actorOf(req), idOf(req), input);
    await audit(req, "tax_declaration_updated", idOf(req), { fields: Object.keys(input) }, "tax");
    return { declaration };
  });
  app.delete("/declarations/:id", full, async (req) => {
    await deleteDeclaration(actorOf(req), idOf(req));
    await audit(req, "tax_declaration_deleted", idOf(req), undefined, "tax");
    return { ok: true };
  });
  app.post("/declarations/:id/verify", write, async (req) => {
    const input = parse(VerifyDeclaration, req.body);
    const declaration = await verifyDeclaration(actorOf(req), idOf(req), input);
    await audit(req, `tax_declaration_${input.status}`, idOf(req), undefined, "tax");
    return { declaration };
  });
  app.get("/declarations/:id/proofs", read, async (req) => ({ items: await listProofs(actorOf(req), idOf(req), false) }));
  app.post("/proofs/:id/review", write, async (req) => {
    const input = parse(ProofReview, req.body);
    const result = await reviewProof(actorOf(req), idOf(req), input);
    await audit(req, `tax_proof_${input.status}`, idOf(req), undefined, "tax");
    return result;
  });
};

/** The signed-in person's own declarations. */
export const hrMyTaxRoutes: FastifyPluginAsync = async (app) => {
  app.setErrorHandler(handleError);
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });
  const read = { preHandler: app.requirePermission("hr_my_tax", "read") };
  const write = { preHandler: app.requirePermission("hr_my_tax", "write") };

  app.get("/config", read, async (req) => {
    const [config, years] = await Promise.all([activeConfig(tenantOf(req)), listFinancialYears(tenantOf(req))]);
    return { ...config, financialYears: years.map((y) => ({ code: y.code, label: y.label, isActive: y.isActive })) };
  });
  app.get("/declarations", read, async (req) => listDeclarations(actorOf(req), parse(DeclarationQuery, req.query), true));
  app.get("/declarations/:id", read, async (req) => ({ declaration: await getDeclaration(actorOf(req), idOf(req), true) }));
  app.post("/declarations", write, async (req, reply) => {
    const declaration = await createDeclaration(actorOf(req), parse(DeclarationInput, req.body));
    await audit(req, "tax_declaration_created", declaration.id, { financialYear: declaration.financialYear }, "tax");
    return reply.code(201).send({ declaration });
  });
  app.patch("/declarations/:id", write, async (req) => {
    const own = await getDeclaration(actorOf(req), idOf(req), true);
    return { declaration: await updateDeclaration(actorOf(req), own.id, parse(DeclarationUpdate, req.body)) };
  });
  app.delete("/declarations/:id", write, async (req) => {
    const own = await getDeclaration(actorOf(req), idOf(req), true);
    await deleteDeclaration(actorOf(req), own.id);
    return { ok: true };
  });
  app.post("/declarations/:id/submit", write, async (req) => {
    const declaration = await submitDeclaration(actorOf(req), idOf(req));
    await audit(req, "tax_declaration_submitted", idOf(req), undefined, "tax");
    return { declaration };
  });
  app.get("/declarations/:id/proofs", read, async (req) => ({ items: await listProofs(actorOf(req), idOf(req), true) }));
  app.post("/proofs", write, async (req, reply) => reply.code(201).send(await addProof(actorOf(req), parse(ProofInput, req.body))));
};
