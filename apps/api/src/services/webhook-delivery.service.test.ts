// Before every delivery the address is checked again (a name can be pointed
// at an internal address after it was saved), and redirects are not followed.
import { beforeEach, expect, it, vi } from "vitest";

const { prismaMock, post, guard } = vi.hoisted(() => ({
  prismaMock: { webhookDelivery: { findUnique: vi.fn(), update: vi.fn() } },
  post: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("../db.js", () => ({ prisma: prismaMock }));
vi.mock("axios", async (orig) => {
  const real = await orig<typeof import("axios")>();
  return { ...real, default: { ...real.default, post } };
});
vi.mock("../lib/public-url.js", async (orig) => ({ ...(await orig<object>()), assertPublicUrl: guard }));

const { attemptDelivery } = await import("./webhook-delivery.service.js");
const delivery = { id: "d1", status: "pending", attempts: 0, event: "visit.completed", payload: { a: 1 }, webhook: { url: "https://hooks.example.org/x", secret: "s" } };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.webhookDelivery.findUnique.mockResolvedValue(delivery);
});

it("does not call an address that now points inside the server's network", async () => {
  const { UnsafeUrlError } = await import("../lib/public-url.js");
  guard.mockRejectedValue(new UnsafeUrlError("The address must be on the public internet."));
  expect(await attemptDelivery("d1")).toBe(false);
  expect(post).not.toHaveBeenCalled();
  expect(prismaMock.webhookDelivery.update).toHaveBeenCalledWith(expect.objectContaining({
    data: expect.objectContaining({ status: "failed", lastError: "The address must be on the public internet." }),
  }));
});

it("delivers to a public address without following redirects", async () => {
  guard.mockResolvedValue(new URL(delivery.webhook.url));
  post.mockResolvedValue({ status: 200 });
  expect(await attemptDelivery("d1")).toBe(true);
  expect(post).toHaveBeenCalledWith(delivery.webhook.url, expect.any(String), expect.objectContaining({ maxRedirects: 0 }));
});
