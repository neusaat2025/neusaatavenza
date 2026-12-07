import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Windows checkouts may have CRLF; compare as LF, which is what the server gets.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const compose = read("../../../../docker-compose.prod.yml");
const deploy = read("../../../../scripts/ops/deploy.sh");
const workflow = read("../../../../.github/workflows/deploy-prod.yml");
const envExample = read("../../../../.env.production.example");
const worker = read("./notifications.worker.ts");

/** The block of one compose service, up to the next top-level service. */
function service(name: string): string {
  const start = compose.indexOf(`\n  ${name}:\n`);
  expect(start, `service ${name}`).toBeGreaterThan(-1);
  const rest = compose.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n|\nvolumes:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("production deployment of the API and its worker", () => {
  it("runs the worker from the API image with the secrets folder mounted read-only", () => {
    const w = service("worker");
    expect(w).toContain('command: ["node", "dist/workers/index.js"]');
    expect(w).toContain("./secrets:/run/secrets:ro");
    expect(w).toContain("<<: *app-env");
    expect(envExample).toContain("FIREBASE_SERVICE_ACCOUNT_PATH=/run/secrets/firebase-adminsdk.json");
  });

  it("publishes ports only from Caddy, and locks down the app containers", () => {
    for (const name of ["postgres", "redis", "minio", "api", "worker", "web"]) {
      expect(service(name), name).not.toMatch(/\n {4}ports:/);
    }
    expect(service("caddy")).toMatch(/\n {4}ports:/);
    expect(compose).toMatch(/x-app-hardening: &app-hardening\n {2}read_only: true/);
    for (const name of ["api", "worker", "web"]) {
      expect(service(name), name).toContain("<<: *app-hardening");
      expect(service(name), name).toContain("noexec");
    }
  });

  it("never lets the API store files on its own disk", () => {
    expect(compose).toContain("STORAGE_DRIVER: s3");
    expect(compose).not.toMatch(/STORAGE_DRIVER: local/);
  });

  it("migrates before it restarts the API, worker and web app", () => {
    const migrate = deploy.indexOf("migrate deploy");
    // The services come from APP_SERVICES: api, worker and web, plus the
    // bundled Caddy unless the server already has a proxy (PROXY_NETWORK).
    expect(deploy).toContain("APP_SERVICES=(api worker web caddy)");
    expect(deploy).toContain("APP_SERVICES=(api worker web)");
    const restart = deploy.indexOf('up -d --remove-orphans "${APP_SERVICES[@]}"');
    expect(migrate).toBeGreaterThan(-1);
    expect(restart).toBeGreaterThan(migrate);
    expect(deploy.indexOf("scripts/ops/backup.sh")).toBeLessThan(migrate);
  });

  it("deploys only on a release or by hand, never on a push", () => {
    expect(workflow).toMatch(/release:\n\s+types: \[published\]/);
    expect(workflow).not.toMatch(/^\s+push:/m);
    expect(workflow).toContain('scripts/ops/deploy.sh "$REF"');
  });

  it("publishes a heartbeat for readiness diagnostics", () => {
    expect(worker).toContain("health:notifications-worker");
  });
});
