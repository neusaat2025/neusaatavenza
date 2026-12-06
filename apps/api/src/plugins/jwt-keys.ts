import { readFileSync } from "node:fs";

/**
 * Phase 6 — JWT key configuration.
 *
 * Production deploys MUST set JWT_ALG=RS256 and supply key files via
 * JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH. The .pem files are loaded
 * at process startup and never serialised back out.
 *
 * Key material is intentionally NOT committed to the repository — see
 * docs/production/jwt-keys.md for how to generate the pair.
 *
 * In development the system falls back to HS256 with JWT_SECRET so local
 * setup remains zero-config.
 */

let cachedSecret: unknown = null;

export type JwtAlg = "RS256" | "HS256";

export function jwtAlgorithm(): JwtAlg {
  const alg = (process.env.JWT_ALG ?? "HS256").toUpperCase();
  if (alg === "RS256" || alg === "HS256") return alg;
  return "HS256";
}

export function jwtSecretConfig():
  | string
  | { private: string; public: string } {
  if (cachedSecret) return cachedSecret as never;
  if (jwtAlgorithm() === "RS256") {
    const privPath = process.env.JWT_PRIVATE_KEY_PATH;
    const pubPath = process.env.JWT_PUBLIC_KEY_PATH;
    if (!privPath || !pubPath) {
      throw new Error(
        "JWT_ALG=RS256 requires JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH",
      );
    }
    cachedSecret = {
      private: readFileSync(privPath, "utf8"),
      public: readFileSync(pubPath, "utf8"),
    };
    return cachedSecret as { private: string; public: string };
  }
  cachedSecret = process.env.JWT_SECRET ?? "dev-secret-change-me";
  if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
    throw new Error(
      "Refusing to start: JWT_SECRET is required in production (or set JWT_ALG=RS256 with key files).",
    );
  }
  return cachedSecret as string;
}
