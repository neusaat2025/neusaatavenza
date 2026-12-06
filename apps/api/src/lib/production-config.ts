/**
 * What a production server must have set before it serves anybody, checked
 * once at start-up by the API and the workers.
 *
 * Problems stop the process: each one would otherwise show up much later as
 * lost data (a key that cannot decrypt what was saved under it), a security
 * hole (selfies encrypted with a key derived from the JWT secret) or broken
 * links in every email. Warnings are logged and the process carries on.
 *
 * Checks that already live next to the code they guard (database and Redis
 * URLs, storage, JWT and platform secrets) are not repeated here.
 */
type Env = Record<string, string | undefined>;

export interface ConfigReport { problems: string[]; warnings: string[] }

const HEX_64 = /^[0-9a-fA-F]{64}$/;

const isHttps = (value: string) => {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
};

export function checkProductionConfig(env: Env): ConfigReport {
  const problems: string[] = [];
  const warnings: string[] = [];
  const set = (name: string) => (env[name] ?? "").trim();

  // Password-reset links and target templates are signed with JWT_SECRET even
  // when access tokens use RS256, so it is needed either way.
  if (set("JWT_SECRET").length < 32) problems.push("JWT_SECRET must be at least 32 characters (openssl rand -hex 48).");
  if (set("JWT_ALG").toUpperCase() === "RS256" && (!set("JWT_PRIVATE_KEY_PATH") || !set("JWT_PUBLIC_KEY_PATH"))) {
    problems.push("JWT_ALG=RS256 needs JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH.");
  }

  for (const name of ["HR_DATA_ENCRYPTION_KEY", "SELFIE_ENCRYPTION_KEY"]) {
    if (!HEX_64.test(set(name))) problems.push(`${name} must be 64 hex characters (openssl rand -hex 32).`);
  }
  if (HEX_64.test(set("HR_DATA_ENCRYPTION_KEY")) && set("HR_DATA_ENCRYPTION_KEY").toLowerCase() === set("SELFIE_ENCRYPTION_KEY").toLowerCase()) {
    problems.push("HR_DATA_ENCRYPTION_KEY and SELFIE_ENCRYPTION_KEY must be different keys.");
  }

  const web = set("WEB_URL");
  if (!web) problems.push("WEB_URL must be set to the web app's address; links in emails use it.");
  else if (!isHttps(web)) problems.push("WEB_URL must start with https://.");

  const origins = set("CORS_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean);
  if (origins.length === 0) problems.push("CORS_ORIGINS must list the web app's address.");
  for (const origin of origins) {
    if (!isHttps(origin)) problems.push(`CORS_ORIGINS entry ${origin} must start with https://.`);
  }
  if (web && origins.length > 0 && isHttps(web) && !origins.includes(new URL(web).origin)) {
    warnings.push(`CORS_ORIGINS does not include WEB_URL (${new URL(web).origin}); the web app will not be able to call the API.`);
  }

  if (!set("SMTP_HOST")) warnings.push("SMTP_HOST is not set: invites, password resets and HR emails will not be sent.");
  else if (!set("SMTP_FROM")) problems.push("SMTP_FROM must be set, for example \"Neusaat Avenza <noreply@your-domain>\", on a domain with SPF and DKIM.");
  if (!set("SENTRY_DSN")) warnings.push("SENTRY_DSN is not set: server errors will only be in the logs.");

  return { problems, warnings };
}

/** Runs the check when NODE_ENV is production; exits on problems. */
export function enforceProductionConfig(who: string, env: Env = process.env, log: (line: string) => void = console.error) {
  if (env.NODE_ENV !== "production") return;
  const { problems, warnings } = checkProductionConfig(env);
  for (const w of warnings) log(`[config] ${who}: warning: ${w}`);
  if (problems.length === 0) return;
  for (const p of problems) log(`[config] ${who}: ${p}`);
  log(`[config] ${who}: not starting until the settings above are fixed.`);
  process.exit(1);
}
