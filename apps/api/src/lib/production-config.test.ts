import { describe, expect, it, vi } from "vitest";
import { checkProductionConfig, enforceProductionConfig } from "./production-config.js";

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const good = {
  NODE_ENV: "production",
  JWT_SECRET: "s".repeat(48),
  HR_DATA_ENCRYPTION_KEY: KEY_A,
  SELFIE_ENCRYPTION_KEY: KEY_B,
  WEB_URL: "https://app.example.com",
  CORS_ORIGINS: "https://app.example.com",
  SMTP_HOST: "smtp.example.com",
  SMTP_FROM: "Neusaat Avenza <noreply@example.com>",
  SENTRY_DSN: "https://k@sentry.example.com/1",
};

describe("production config check", () => {
  it("accepts a complete production setup", () => {
    expect(checkProductionConfig(good)).toEqual({ problems: [], warnings: [] });
  });

  it("refuses missing, short or shared encryption keys", () => {
    expect(checkProductionConfig({ ...good, HR_DATA_ENCRYPTION_KEY: undefined }).problems).toEqual([expect.stringContaining("HR_DATA_ENCRYPTION_KEY must be 64 hex")]);
    expect(checkProductionConfig({ ...good, SELFIE_ENCRYPTION_KEY: "abc" }).problems).toEqual([expect.stringContaining("SELFIE_ENCRYPTION_KEY must be 64 hex")]);
    expect(checkProductionConfig({ ...good, SELFIE_ENCRYPTION_KEY: KEY_A.toUpperCase() }).problems).toEqual([expect.stringContaining("must be different")]);
  });

  it("needs a long JWT secret, and key files for RS256", () => {
    expect(checkProductionConfig({ ...good, JWT_SECRET: "short" }).problems).toEqual([expect.stringContaining("JWT_SECRET must be at least 32")]);
    expect(checkProductionConfig({ ...good, JWT_ALG: "rs256", JWT_PRIVATE_KEY_PATH: "/run/secrets/k" }).problems).toEqual(["JWT_ALG=RS256 needs JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH."]);
    expect(checkProductionConfig({ ...good, JWT_ALG: "RS256", JWT_PRIVATE_KEY_PATH: "/a", JWT_PUBLIC_KEY_PATH: "/b" }).problems).toEqual([]);
  });

  it("needs https addresses for the web app and CORS", () => {
    expect(checkProductionConfig({ ...good, WEB_URL: undefined }).problems).toEqual([expect.stringContaining("WEB_URL must be set")]);
    expect(checkProductionConfig({ ...good, WEB_URL: "http://app.example.com" }).problems).toEqual(["WEB_URL must start with https://."]);
    expect(checkProductionConfig({ ...good, CORS_ORIGINS: " " }).problems).toEqual(["CORS_ORIGINS must list the web app's address."]);
    expect(checkProductionConfig({ ...good, CORS_ORIGINS: "https://app.example.com,http://localhost:3000" }).problems)
      .toEqual(["CORS_ORIGINS entry http://localhost:3000 must start with https://."]);
    expect(checkProductionConfig({ ...good, CORS_ORIGINS: "https://other.example.com" }).warnings).toEqual([expect.stringContaining("does not include WEB_URL")]);
  });

  it("warns without SMTP or Sentry, and needs a sender once SMTP is set", () => {
    const r = checkProductionConfig({ ...good, SMTP_HOST: "", SMTP_FROM: "", SENTRY_DSN: undefined });
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual([expect.stringContaining("SMTP_HOST"), expect.stringContaining("SENTRY_DSN")]);
    expect(checkProductionConfig({ ...good, SMTP_FROM: undefined }).problems).toEqual([expect.stringContaining("SMTP_FROM must be set")]);
  });

  it("only stops the process in production, and only for problems", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const log = vi.fn();
    try {
      enforceProductionConfig("api", { NODE_ENV: "development" }, log);
      expect(log).not.toHaveBeenCalled();
      enforceProductionConfig("api", { ...good, SENTRY_DSN: "" }, log);
      expect(exit).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(expect.stringContaining("warning: SENTRY_DSN"));
      enforceProductionConfig("worker", { ...good, WEB_URL: "" }, log);
      expect(exit).toHaveBeenCalledWith(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("worker: WEB_URL must be set"));
    } finally {
      exit.mockRestore();
    }
  });
});
