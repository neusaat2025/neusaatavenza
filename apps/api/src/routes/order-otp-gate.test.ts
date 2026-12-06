// An order leaves draft only when the customer says so.
//
// The rep is the person this control constrains, so the tests that matter are
// the ones about the ways a rep could get past it or get the code: advancing
// without one, reusing one, spending a code issued for a different commitment,
// reading the code out of a response, or steering the SMS to a phone they hold.
//
// The gate is enforced inside `PATCH /:id/status` rather than by a separate
// verify endpoint, so that route stays the only writer of an order's status —
// which is why these tests drive it directly.
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => {
  const tx = {
    approvalStep: { create: vi.fn() },
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    order: { update: vi.fn(), findUniqueOrThrow: vi.fn() },
    secondaryOrder: { update: vi.fn() },
    stockist: { update: vi.fn() },
    product: { update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    orderOtpChallenge: { updateMany: vi.fn() },
  };
  return {
    prismaMock: {
      order: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
      secondaryOrder: { findUnique: vi.fn(), update: vi.fn() },
      stockist: { findUnique: vi.fn(), findFirst: vi.fn() },
      chemist: { findFirst: vi.fn() },
      tenant: { findUnique: vi.fn() },
      orderOtpChallenge: {
        findMany: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
      __tx: tx,
    },
  };
});

vi.mock("../db.js", () => ({ prisma: prismaMock }));
// Route contract tests isolate the workflow resolver; its real authorization,
// inventory and idempotency are exercised in order-workflow.test.ts.
vi.mock("../services/order-workflow.service.js", async (original) => ({
  ...await original<Record<string, unknown>>(),
  orderActor: vi.fn(async (u: any) => ({ ...u, admin: u.role === "admin", store: false, access: "write" })),
  orderScope: vi.fn(async (u: any) => ({ tenantId: u.tenantId, repId: u.sub })),
  assertOrderStockist: vi.fn(async () => prismaMock.stockist.findFirst({})),
  confirmPrimary: vi.fn(async (tx: any, o: any) => tx.order.update({ where: { id: o.id }, data: { status: "confirmed", approvalStatus: "pending" } })),
}));
vi.mock("../queues.js", () => ({ enqueueAudit: vi.fn(), notificationsQueue: { add: vi.fn() } }));
vi.mock("../services/order-notify.service.js", () => ({
  notifyOrderStatus: vi.fn(async () => false),
}));

/** The SMS provider. Captures what would have been texted, and to whom. */
const smsMock = vi.hoisted(() => ({
  sendOtpSms: vi.fn(async () => ({ ok: true as const, providerMessageId: "msg-1" })),
  isMsg91Configured: vi.fn(() => true),
}));
vi.mock("../services/msg91.service.js", () => smsMock);

const { orderRoutes } = await import("./orders.js");
const { hashOtpCode } = await import("../services/order-otp.js");

const SECRET = "test-encryption-key";
const ORDER_ID = "order_1";

let caller: { tenantId: string; sub: string; role: string };

async function buildApp() {
  const app = Fastify();
  app.decorate("authenticate", async (req: any) => { req.user = caller; });
  app.decorate("requireRole", (_r: string[]) => async (req: any) => { req.user = caller; });
  app.decorate("requirePermission", (_m: string, _l?: string) => async (req: any) => { req.user = caller; });
  await app.register(orderRoutes, { prefix: "/orders" });
  return app;
}

/** A draft order belonging to the calling rep, on a stockist with a mobile. */
function draftOrder(over: Record<string, unknown> = {}) {
  return {
    workflowVersion: 2, version: 0, approvalStatus: "draft", allocations: [],
    id: ORDER_ID,
    tenantId: "t1",
    repId: "rep-1",
    stockistId: "stk-1",
    status: "draft",
    invoiceNo: null,
    deliveryDate: null,
    totalValueWithGst: 1000,
    paidAmount: 0,
    items: [{ productId: "p1", quantity: 2 }],
    stockist: { name: "Apex Distributors", phone: "9876543210", phone2: null },
    ...over,
  };
}

/** A live challenge for `code`, authorising `targetStatus`. */
function liveChallengeRow(code: string, targetStatus = "confirmed", over: Record<string, unknown> = {}) {
  return {
    id: "chal_1",
    tenantId: "t1",
    orderKind: "primary",
    orderId: ORDER_ID,
    targetStatus,
    codeHash: hashOtpCode(code, ORDER_ID, SECRET),
    identifier: "919876543210",
    attempts: 0,
    resends: 0,
    lastSentAt: new Date(Date.now() - 120_000),
    expiresAt: new Date(Date.now() + 300_000),
    consumedAt: null,
    cancelledAt: null,
    requestedById: "rep-1",
    ...over,
  };
}

/** Turn the tenant OTP setting on or off. */
function otpSetting(enabled: boolean) {
  prismaMock.tenant.findUnique.mockResolvedValue({
    name: "Acme Pharma",
    settings: enabled ? { orderOtp: { enabled: true } } : {},
  });
}

beforeEach(() => {
  prismaMock.order.findFirst.mockResolvedValue({ id: ORDER_ID });
  prismaMock.__tx.order.findUniqueOrThrow.mockImplementation(() => prismaMock.order.findUnique({}));
  vi.clearAllMocks();
  process.env.ENCRYPTION_KEY = SECRET;
  delete process.env.ORDER_OTP_SECRET;
  caller = { tenantId: "t1", sub: "rep-1", role: "mr" };

  otpSetting(true);
  prismaMock.order.findUnique.mockResolvedValue(draftOrder());
  prismaMock.orderOtpChallenge.findMany.mockResolvedValue([]);
  prismaMock.orderOtpChallenge.create.mockImplementation(async ({ data }: any) => ({
    ...liveChallengeRow("000000"),
    ...data,
  }));
  prismaMock.orderOtpChallenge.update.mockImplementation(async ({ data }: any) => ({
    ...liveChallengeRow("000000"),
    ...data,
  }));
  prismaMock.orderOtpChallenge.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.__tx.orderOtpChallenge.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.__tx.product.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.__tx.stockist.update.mockResolvedValue({});
  prismaMock.__tx.order.update.mockResolvedValue({
    ...draftOrder({ status: "confirmed" }),
    items: [],
    rep: { name: "R" },
  });
  prismaMock.stockist.findUnique.mockResolvedValue({ name: "Apex", phone: "9876543210" });
  smsMock.isMsg91Configured.mockReturnValue(true);
  smsMock.sendOtpSms.mockResolvedValue({ ok: true, providerMessageId: "msg-1" });
});

async function advance(body: Record<string, unknown>) {
  const app = await buildApp();
  return app.inject({ method: "PATCH", url: `/orders/${ORDER_ID}/status`, payload: body });
}

describe("the gate on leaving draft", () => {
  it("refuses to advance without the customer's code", async () => {
    const res = await advance({ status: "confirmed" });

    expect(res.statusCode).toBe(428);
    expect(res.json().error).toBe("otp_required");
    expect(res.json().reason).toBe("code_needed");
    // Names the customer so the rep knows whose phone to expect it on.
    expect(res.json().message).toContain("Apex Distributors");
    // And the order did not move.
    expect(prismaMock.__tx.order.update).not.toHaveBeenCalled();
  });

  it("advances with the right code, and spends it in the same transaction", async () => {
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([liveChallengeRow("123456")]);

    const res = await advance({ status: "confirmed", otp: "123456" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.__tx.order.update).toHaveBeenCalled();
    // Spent conditionally, inside the transaction that moved the order.
    expect(prismaMock.__tx.orderOtpChallenge.updateMany).toHaveBeenCalledWith({
      where: { id: "chal_1", consumedAt: null, cancelledAt: null },
      data: { consumedAt: expect.any(Date) },
    });
  });

  it("refuses a wrong code and records the attempt", async () => {
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([liveChallengeRow("123456")]);

    const res = await advance({ status: "confirmed", otp: "999999" });

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("otp_invalid");
    expect(res.json().attemptsRemaining).toBe(4);
    expect(prismaMock.orderOtpChallenge.update).toHaveBeenCalledWith({
      where: { id: "chal_1" },
      data: { attempts: { increment: 1 } },
    });
    expect(prismaMock.__tx.order.update).not.toHaveBeenCalled();
  });

  it("will not spend a code issued for a different commitment", async () => {
    // The customer agreed to `submitted`. That is not agreement to `confirmed`,
    // and the challenge is looked up by target status so the code simply is not
    // found for this transition.
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([]);

    const res = await advance({ status: "confirmed", otp: "123456" });

    expect(res.statusCode).toBe(422);
    expect(res.json().message).toContain("Send one first");
    expect(prismaMock.orderOtpChallenge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ targetStatus: "confirmed", orderKind: "primary" }),
      }),
    );
  });

  it("refuses a code a concurrent request already spent", async () => {
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([liveChallengeRow("123456")]);
    // The conditional spend matches nothing: somebody else got there first.
    prismaMock.__tx.orderOtpChallenge.updateMany.mockResolvedValue({ count: 0 });

    const res = await advance({ status: "confirmed", otp: "123456" });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("otp_already_used");
  });

  it("never puts the code in the response, on success or failure", async () => {
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([liveChallengeRow("123456")]);

    const wrong = await advance({ status: "confirmed", otp: "999999" });
    const right = await advance({ status: "confirmed", otp: "123456" });

    for (const res of [wrong, right]) {
      expect(res.body).not.toContain("123456");
      // Nor the hash, which for a six-digit code is a million guesses offline.
      expect(res.body).not.toContain(hashOtpCode("123456", ORDER_ID, SECRET));
    }
  });
});

describe("what the gate deliberately does not cover", () => {
  it("lets a rep cancel a draft without the customer's permission", async () => {
    // Needing a customer's code to abandon an order never placed would leave a
    // rep unable to tidy up whenever a stockist did not pick up the phone.
    prismaMock.__tx.order.update.mockResolvedValue({
      ...draftOrder({ status: "cancelled" }), items: [], rep: { name: "R" },
    });

    const res = await advance({ status: "cancelled", cancelReason: "Keyed twice" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.__tx.order.update).toHaveBeenCalled();
  });

  it("does not let the legacy status endpoint bypass warehouse authority", async () => {
    // The customer commits once. Asking again at billing and dispatch trains
    // everybody to read codes out without listening.
    prismaMock.order.findUnique.mockResolvedValue(draftOrder({ status: "confirmed" }));
    prismaMock.__tx.order.update.mockResolvedValue({
      ...draftOrder({ status: "dispatched" }), items: [], rep: { name: "R" },
    });

    const res = await advance({ status: "dispatched" });

    expect(res.statusCode).toBe(403);
  });

  it("does nothing at all when the tenant has the setting off", async () => {
    otpSetting(false);
    const res = await advance({ status: "confirmed" });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.orderOtpChallenge.findMany).not.toHaveBeenCalled();
  });
});

describe("sending the code", () => {
  async function send(body: Record<string, unknown> = { status: "confirmed" }) {
    const app = await buildApp();
    return app.inject({ method: "POST", url: `/orders/${ORDER_ID}/otp`, payload: body });
  }

  it("texts the number on the customer master record", async () => {
    const res = await send();

    expect(res.statusCode).toBe(200);
    expect(smsMock.sendOtpSms).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "919876543210" }),
    );
  });

  it("ignores any number the caller tries to supply", async () => {
    // The whole control rests on this. A number a rep can name is a number a rep
    // can own, and then the code comes back to the person it constrains.
    await send({ status: "confirmed", phone: "9000000001", identifier: "919000000001" });

    expect(smsMock.sendOtpSms).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "919876543210" }),
    );
  });

  it("tells the rep only which phone, not the number", async () => {
    const res = await send();
    const body = res.json();

    expect(body.challenge.maskedPhone).toBe("••10");
    expect(res.body).not.toContain("9876543210");
    // And never the code.
    const sent = smsMock.sendOtpSms.mock.calls.at(0)?.at(0) as { code: string } | undefined;
    expect(sent?.code).toMatch(/^\d{6}$/);
    expect(res.body).not.toContain(sent!.code);
  });

  it("names the order in the message, so the customer knows what they approve", async () => {
    await send();
    expect(smsMock.sendOtpSms).toHaveBeenCalledWith(
      expect.objectContaining({ orderReference: ORDER_ID.slice(-6).toUpperCase() }),
    );
  });

  it("says so plainly when the customer has no usable mobile", async () => {
    prismaMock.order.findUnique.mockResolvedValue(
      draftOrder({ stockist: { name: "Apex Distributors", phone: "1234567890", phone2: null } }),
    );

    const res = await send();

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("no_phone");
    // The fix is in the master record, and the message says where to go.
    expect(res.json().message).toContain("Apex Distributors");
    expect(smsMock.sendOtpSms).not.toHaveBeenCalled();
  });

  it("falls back to the second number when the first is unusable", async () => {
    prismaMock.order.findUnique.mockResolvedValue(
      draftOrder({ stockist: { name: "Apex", phone: "not-a-number", phone2: "+91 98765 43211" } }),
    );

    await send();

    expect(smsMock.sendOtpSms).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "919876543211" }),
    );
  });

  it("voids the challenge when the provider refuses, so no allowance is burnt", async () => {
    smsMock.sendOtpSms.mockResolvedValue({
      ok: false,
      retryable: true,
      error: "The SMS provider is temporarily unavailable.",
    } as never);

    const res = await send();

    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe("provider_failed");
    // A challenge whose SMS never left is a code nobody can supply.
    expect(prismaMock.orderOtpChallenge.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { cancelledAt: expect.any(Date) } }),
    );
  });

  it("refuses to send for a transition that does not need one", async () => {
    prismaMock.order.findUnique.mockResolvedValue(draftOrder({ status: "confirmed" }));
    const res = await send({ status: "confirmed" });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe("otp_not_required");
    expect(smsMock.sendOtpSms).not.toHaveBeenCalled();
  });

  it("refuses to send when the tenant has the setting off", async () => {
    otpSetting(false);
    const res = await send();

    expect(res.statusCode).toBe(409);
    expect(smsMock.sendOtpSms).not.toHaveBeenCalled();
  });

  it("holds the line during the resend cooldown", async () => {
    prismaMock.orderOtpChallenge.findMany.mockResolvedValue([
      liveChallengeRow("123456", "confirmed", { lastSentAt: new Date() }),
    ]);

    const res = await send();

    expect(res.statusCode).toBe(429);
    expect(res.json().error).toBe("cooldown");
    expect(res.headers["retry-after"]).toBeDefined();
    expect(smsMock.sendOtpSms).not.toHaveBeenCalled();
  });
});

describe("a misconfigured server fails closed", () => {
  it("refuses to advance rather than skipping the control", async () => {
    // The dangerous direction is silently letting orders through because the
    // provider is missing: an admin switched this on deliberately.
    smsMock.isMsg91Configured.mockReturnValue(false);

    const res = await advance({ status: "confirmed" });

    expect(res.statusCode).toBe(428);
    expect(res.json().reason).toBe("not_configured");
    expect(prismaMock.__tx.order.update).not.toHaveBeenCalled();
  });

  it("says what is missing when there is no secret to hash with", async () => {
    delete process.env.ENCRYPTION_KEY;
    delete process.env.ORDER_OTP_SECRET;

    const res = await advance({ status: "confirmed" });

    expect(res.statusCode).toBe(428);
    expect(res.json().message).toContain("ORDER_OTP_SECRET");

    process.env.ENCRYPTION_KEY = SECRET;
  });
});
