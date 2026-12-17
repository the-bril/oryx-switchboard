import { checkApiKeyPolicy, hashApiKey, hashSessionToken } from "@oryx/auth";
import { apiKeys, eq, sessions, users } from "@oryx/database";
import type { MiddlewareHandler } from "hono";
import type { GatewayBindings } from "../env.js";
import { getDb } from "../services/gateway-store.js";

export interface AuthenticatedAdmin {
  userId: string;
  email: string;
  name: string;
  role: string;
}

export interface AuthenticatedApiKey {
  id: string;
  name: string;
  allowedModels: string[] | null;
  allowedProviders: string[] | null;
  rateLimitRpm: number | null;
  usageLimitTokens: number | null;
  totalTokensUsed: number;
}

export type AppVariables = {
  admin?: AuthenticatedAdmin;
  apiKey?: AuthenticatedApiKey;
};

function extractBearerOrCookie(c: Parameters<MiddlewareHandler>[0]): string | null {
  const auth = c.req.header("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const cookie = c.req.header("cookie");
  if (cookie) {
    for (const part of cookie.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === "oryx_session") return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

export const requireAdminSession: MiddlewareHandler<{
  Bindings: GatewayBindings;
  Variables: AppVariables;
}> = async (c, next) => {
  const token = extractBearerOrCookie(c);
  if (!token) {
    return c.json({ error: { message: "Authentication required", code: "UNAUTHENTICATED" } }, 401);
  }
  const tokenHash = await hashSessionToken(token);
  const db = getDb(c.env);
  const rows = await db
    .select({
      sessionId: sessions.id,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .limit(1);

  const session = rows[0];
  if (!session || session.expiresAt < Date.now()) {
    return c.json({ error: { message: "Invalid or expired session", code: "UNAUTHENTICATED" } }, 401);
  }

  c.set("admin", {
    userId: session.userId,
    email: session.email,
    name: session.name,
    role: session.role,
  });
  await next();
};

export const requireApiKey: MiddlewareHandler<{
  Bindings: GatewayBindings;
  Variables: AppVariables;
}> = async (c, next) => {
  const authHeader = c.req.header("authorization");
  const xApiKey = c.req.header("x-api-key");
  const rawKey = xApiKey?.trim() || (authHeader?.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : null);

  if (!rawKey) {
    return c.json({ error: { message: "Missing API key", type: "authentication_error" } }, 401);
  }

  const keyHash = await hashApiKey(rawKey);
  const db = getDb(c.env);
  const rows = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).limit(1);
  const record = rows[0];

  if (!record) {
    return c.json({ error: { message: "Invalid API key", type: "authentication_error" } }, 401);
  }

  const allowedModels = record.allowedModelsJson
    ? (JSON.parse(record.allowedModelsJson) as string[])
    : null;
  const allowedProviders = record.allowedProvidersJson
    ? (JSON.parse(record.allowedProvidersJson) as string[])
    : null;

  const policyCheck = checkApiKeyPolicy(
    {
      status: record.status,
      allowedModels,
      allowedProviders,
      expiresAt: record.expiresAt,
      usageLimitTokens: record.usageLimitTokens,
      totalTokensUsed: record.totalTokensUsed,
    },
    {},
  );

  if (!policyCheck.allowed) {
    return c.json(
      { error: { message: policyCheck.reason, type: "permission_error" } },
      policyCheck.status as 401 | 403 | 429,
    );
  }

  // Optional Durable Object RPM enforcement
  if (record.rateLimitRpm && c.env.COORDINATOR) {
    const stub = c.env.COORDINATOR.get(c.env.COORDINATOR.idFromName("global"));
    const rlRes = await stub.fetch("https://coordinator/ratelimit", {
      method: "POST",
      body: JSON.stringify({ key: `apikey:${record.id}`, limitRpm: record.rateLimitRpm }),
    });
    if (rlRes.status === 429) {
      return c.json(
        { error: { message: "API key rate limit exceeded", type: "rate_limit_error" } },
        429,
      );
    }
  }

  c.set("apiKey", {
    id: record.id,
    name: record.name,
    allowedModels,
    allowedProviders,
    rateLimitRpm: record.rateLimitRpm,
    usageLimitTokens: record.usageLimitTokens,
    totalTokensUsed: record.totalTokensUsed,
  });

  await next();
};
