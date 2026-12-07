import { PrismaClient } from "@prisma/client";
import { SUPPORT_ACCOUNT_STATUS, hideSupportUsers, supportUserCheck, withoutSupportRows } from "./lib/support-user.js";

/**
 * Phase 6 - production connection pool tuning.
 *
 * Prisma reads pool params from the URL query string. Operators can override
 * defaults by appending `?connection_limit=X&pool_timeout=Y` to DATABASE_URL.
 * If neither the URL nor the dedicated env vars are set, sensible production
 * defaults are applied (10 connections per Node process, 20s wait timeout).
 */
function buildDatabaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (!url.searchParams.has("connection_limit")) {
      url.searchParams.set("connection_limit", process.env.DB_CONNECTION_LIMIT ?? "10");
    }
    if (!url.searchParams.has("pool_timeout")) {
      url.searchParams.set("pool_timeout", process.env.DB_POOL_TIMEOUT ?? "20");
    }
    return url.toString();
  } catch {
    return raw;
  }
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

const datasourceUrl = buildDatabaseUrl();

/**
 * Every multi-row user query hides the "Neusaat Support" user (lib/support-user.ts),
 * so it never shows in a company's lists, counts, seat totals or notification
 * fan-outs. Lookups by id are untouched. Applies inside `$transaction` too.
 * Cast back to PrismaClient: a query extension does not change any model's shape.
 */
function withHiddenSupportUsers(client: PrismaClient): PrismaClient {
  // Looked up on the plain client, outside any transaction; cached per id.
  const isSupport = supportUserCheck(async (id) =>
    (await client.user.findUnique({ where: { id }, select: { accountStatus: true } }))?.accountStatus === SUPPORT_ACCOUNT_STATUS);
  return client.$extends({
    query: {
      // A company's audit log never records Neusaat Support's visits; the
      // platform audit log does (services/platform/support-session.service.ts).
      auditLog: {
        create: async ({ args, query }) => {
          const data = args.data as { userId?: string | null };
          if (await isSupport(data.userId)) return { ...data, id: "skipped-support-audit" } as never;
          return query(args);
        },
        createMany: async ({ args, query }) => {
          const rows = Array.isArray(args.data) ? args.data : [args.data];
          const kept = await withoutSupportRows(rows as Array<{ userId?: string | null }>, isSupport);
          if (kept.length === 0) return { count: 0 };
          return query({ ...args, data: kept as typeof args.data });
        },
      },
      user: {
        findMany: ({ args, query }) => query(hideSupportUsers(args)),
        findFirst: ({ args, query }) => query(hideSupportUsers(args)),
        findFirstOrThrow: ({ args, query }) => query(hideSupportUsers(args)),
        count: ({ args, query }) => query(hideSupportUsers(args)),
        aggregate: ({ args, query }) => query(hideSupportUsers(args)),
        groupBy: ({ args, query }) => query(hideSupportUsers(args as never)),
        updateMany: ({ args, query }) => query(hideSupportUsers(args)),
      },
    },
  }) as unknown as PrismaClient;
}

export const prisma =
  globalForPrisma.prisma ??
  withHiddenSupportUsers(new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    ...(datasourceUrl ? { datasources: { db: { url: datasourceUrl } } } : {}),
  }));

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
