import {
  fromAnthropicRequest,
  fromOpenAIRequest,
  toAnthropicRequest,
  toGeminiRequest,
  toOpenAIRequest,
} from "@oryx/adapters";
import { generateApiKey, isOriginAllowed, parseAllowedOrigins } from "@oryx/auth";
import { and, apiKeys, combos, desc, eq, inArray, like, or, providerAccounts, sql, usageLogs } from "@oryx/database";
import { antigravityAdapter, PROVIDER_CATALOG } from "@oryx/providers";
import {
  antigravityOAuthExchangeSchema,
  createAccountSchema,
  createApiKeySchema,
  createComboSchema,
  decryptSecret,
  encryptSecret,
  import9RouterBatchSchema,
  isPrivateOrBlockedHostname,
  providerIdSchema,
  routingSettingsSchema,
  translatorPreviewSchema,
  updateAccountSchema,
  updateApiKeySchema,
  updateComboSchema,
  type AuthType,
  type DecryptedCredential,
  type ProviderId,
} from "@oryx/shared";
import { Hono } from "hono";
import type { GatewayBindings } from "../env.js";
import { requireAdminSession, type AppVariables } from "../middleware/auth.js";
import {
  fetchLiveModels,
  getDb,
  getRoutingSettings,
  getUsageDetails,
  getUsageStats,
  recordAuditLog,
  saveRoutingSettings,
  type UsagePeriod,
} from "../services/gateway-store.js";
import { executeGatewayCompletion } from "./v1.js";

const ANTIGRAVITY_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
];
const ANTIGRAVITY_IDE_UA = "antigravity/ide/2.11.0 darwin/arm64";

export function createAdminRoutes(fetcher: typeof fetch = fetch) {
  const app = new Hono<{ Bindings: GatewayBindings; Variables: AppVariables }>();
  app.use("*", requireAdminSession);

  app.get("/overview", async (c) => {
    const db = getDb(c.env);
    const [accounts, keys, logs] = await Promise.all([
      db
        .select({
          providerId: providerAccounts.providerId,
          status: providerAccounts.status,
          cooldownUntil: providerAccounts.cooldownUntil,
        })
        .from(providerAccounts),
      db.select({ status: apiKeys.status }).from(apiKeys),
      db.select().from(usageLogs).orderBy(desc(usageLogs.createdAt)).limit(100),
    ]);

    const totalRequests = logs.length;
    const errorRequests = logs.filter((l) => l.statusCode >= 400).length;
    const totalTokens = logs.reduce((acc, l) => acc + l.inputTokens + l.outputTokens, 0);
    const avgLatencyMs =
      logs.length > 0
        ? Math.round(logs.reduce((acc, l) => acc + l.durationMs, 0) / logs.length)
        : 0;

    return c.json({
      stats: {
        activeProviders: new Set(accounts.filter((a) => a.status === "active").map((a) => a.providerId))
          .size,
        totalAccounts: accounts.length,
        activeAccounts: accounts.filter((a) => a.status === "active").length,
        cooldownAccounts: accounts.filter((a) => a.cooldownUntil && a.cooldownUntil > Date.now())
          .length,
        activeApiKeys: keys.filter((k) => k.status === "active").length,
        recentRequests: totalRequests,
        recentErrorRate: totalRequests > 0 ? Number(((errorRequests / totalRequests) * 100).toFixed(1)) : 0,
        recentTokens: totalTokens,
        avgLatencyMs,
      },
      recentLogs: logs.slice(0, 15),
    });
  });

  app.get("/providers", async (c) => {
    const db = getDb(c.env);
    const rows = await db
      .select({
        providerId: providerAccounts.providerId,
        count: sql<number>`count(*)`,
      })
      .from(providerAccounts)
      .groupBy(providerAccounts.providerId);
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.providerId, Number(row.count));
    }
    return c.json({
      providers: PROVIDER_CATALOG.map((p) => ({
        ...p,
        accountCount: counts.get(p.id) ?? 0,
      })),
    });
  });

  app.get("/accounts", async (c) => {
    const db = getDb(c.env);
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 100)));
    const offset = Math.max(0, Number(c.req.query("offset") ?? 0));
    const provider = c.req.query("provider")?.trim();
    const status = c.req.query("status")?.trim();
    const q = c.req.query("q")?.trim();

    const filters = [];
    if (provider) filters.push(eq(providerAccounts.providerId, provider));
    if (status) filters.push(eq(providerAccounts.status, status));
    if (q) {
      const pattern = `%${q}%`;
      filters.push(
        or(like(providerAccounts.name, pattern), like(providerAccounts.providerId, pattern)),
      );
    }
    const whereClause = filters.length > 0 ? and(...filters) : undefined;

    const [rows, countRows] = await Promise.all([
      db
        .select({
          id: providerAccounts.id,
          providerId: providerAccounts.providerId,
          name: providerAccounts.name,
          authType: providerAccounts.authType,
          baseUrl: providerAccounts.baseUrl,
          status: providerAccounts.status,
          priority: providerAccounts.priority,
          weight: providerAccounts.weight,
          cooldownUntil: providerAccounts.cooldownUntil,
          totalRequests: providerAccounts.totalRequests,
          failedRequests: providerAccounts.failedRequests,
          lastSuccessAt: providerAccounts.lastSuccessAt,
          lastErrorAt: providerAccounts.lastErrorAt,
          lastErrorMessage: providerAccounts.lastErrorMessage,
          createdAt: providerAccounts.createdAt,
        })
        .from(providerAccounts)
        .where(whereClause)
        .orderBy(desc(providerAccounts.createdAt))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)` })
        .from(providerAccounts)
        .where(whereClause),
    ]);

    return c.json({
      accounts: rows,
      total: Number(countRows[0]?.count ?? rows.length),
      limit,
      offset,
    });
  });

  app.post("/accounts/import-9router", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = import9RouterBatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: "Invalid 9Router import batch", issues: parsed.error.issues } },
        400,
      );
    }

    const now = Date.now();
    const db = getDb(c.env);
    const skipped: Array<{ index: number; provider: string; reason: string }> = [];
    const preparedRows: Array<typeof providerAccounts.$inferInsert> = [];

    for (let i = 0; i < parsed.data.connections.length; i++) {
      const conn = parsed.data.connections[i]!;
      const providerId = normalize9RouterProvider(conn.provider);
      if (!providerId) {
        skipped.push({ index: i, provider: conn.provider, reason: "Unsupported provider" });
        continue;
      }

      const apiKey = conn.apiKey?.trim() || undefined;
      const accessToken = conn.accessToken?.trim() || undefined;
      const refreshToken = conn.refreshToken?.trim() || undefined;
      if (!apiKey && !accessToken && !refreshToken) {
        skipped.push({ index: i, provider: conn.provider, reason: "Missing credentials" });
        continue;
      }

      const baseUrl = conn.baseUrl?.trim() || null;
      if (
        baseUrl &&
        c.env.ALLOW_PRIVATE_UPSTREAM !== "true" &&
        isPrivateOrBlockedHostname(baseUrl)
      ) {
        skipped.push({ index: i, provider: conn.provider, reason: "Blocked private baseUrl" });
        continue;
      }

      const extra: Record<string, string> = {};
      if (conn.scope) extra.scope = conn.scope;
      if (conn.providerSpecificData) {
        for (const [k, v] of Object.entries(conn.providerSpecificData)) {
          if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
            extra[k] = String(v);
          }
        }
      }

      const expiresAtMs = parseTimestampMs(conn.expiresAt);
      const credentials: DecryptedCredential = {
        ...(apiKey ? { apiKey } : {}),
        ...(accessToken ? { accessToken } : {}),
        ...(refreshToken ? { refreshToken } : {}),
        ...(expiresAtMs ? { expiresAt: expiresAtMs } : {}),
        ...(conn.projectId?.trim() ? { projectId: conn.projectId.trim() } : {}),
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      };

      const encrypted = await encryptSecret(JSON.stringify(credentials), c.env.ENCRYPTION_KEY);
      const id = conn.id?.trim() || crypto.randomUUID();
      const name = (conn.name?.trim() || conn.email?.trim() || `${providerId}-${id.slice(0, 8)}`).slice(
        0,
        100,
      );
      const authType = normalize9RouterAuthType(conn.authType, Boolean(apiKey));
      const status = conn.isActive === false ? "disabled" : "active";
      const priority = Math.min(1000, Math.max(0, Math.round(conn.priority ?? 100)));
      const weight = Math.min(1000, Math.max(1, Math.round(conn.weight ?? 1)));

      preparedRows.push({
        id,
        providerId,
        name,
        authType,
        baseUrl,
        encryptedCredentials: encrypted,
        status,
        priority,
        weight,
        lastErrorAt: parseTimestampMs(conn.lastErrorAt) ?? null,
        lastErrorMessage: conn.lastError ? conn.lastError.slice(0, 500) : null,
        metadataJson: conn.email ? JSON.stringify({ email: conn.email, source: "9router" }) : null,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (preparedRows.length > 0) {
      const statements = preparedRows.map((row) =>
        db
          .insert(providerAccounts)
          .values(row)
          .onConflictDoUpdate({
            target: providerAccounts.id,
            set: {
              providerId: row.providerId,
              name: row.name,
              authType: row.authType,
              baseUrl: row.baseUrl,
              encryptedCredentials: row.encryptedCredentials,
              status: row.status,
              priority: row.priority,
              weight: row.weight,
              lastErrorAt: row.lastErrorAt,
              lastErrorMessage: row.lastErrorMessage,
              metadataJson: row.metadataJson,
              updatedAt: now,
            },
          }),
      );
      await db.batch(statements as [typeof statements[0], ...typeof statements]);

      await recordAuditLog(db, {
        userId: c.get("admin")?.userId,
        action: "account.import_9router",
        targetType: "provider_account",
        detail: { imported: preparedRows.length, skipped: skipped.length },
      });
    }

    return c.json({
      imported: preparedRows.length,
      skipped: skipped.length,
      errors: skipped.slice(0, 20),
    });
  });

  app.post("/accounts", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid account payload", issues: parsed.error.issues } }, 400);
    }

    const d = parsed.data;
    if (d.providerId !== "antigravity") {
      return c.json(
        { error: { message: `Provider '${d.providerId}' is not supported; only antigravity is supported` } },
        400,
      );
    }

    if (
      d.baseUrl &&
      c.env.ALLOW_PRIVATE_UPSTREAM !== "true" &&
      isPrivateOrBlockedHostname(d.baseUrl)
    ) {
      return c.json(
        { error: { message: "Custom baseUrl points to a blocked or private network address" } },
        400,
      );
    }

    if (!d.apiKey && !d.accessToken && !d.refreshToken) {
      return c.json(
        { error: { message: "Provide either apiKey or OAuth accessToken/refreshToken" } },
        400,
      );
    }

    const credentials: DecryptedCredential = {
      ...(d.apiKey ? { apiKey: d.apiKey } : {}),
      ...(d.accessToken ? { accessToken: d.accessToken } : {}),
      ...(d.refreshToken ? { refreshToken: d.refreshToken } : {}),
      ...(d.expiresAt ? { expiresAt: d.expiresAt } : {}),
      ...(d.projectId ? { projectId: d.projectId } : {}),
    };

    const encrypted = await encryptSecret(JSON.stringify(credentials), c.env.ENCRYPTION_KEY);
    const now = Date.now();
    const id = crypto.randomUUID();
    const db = getDb(c.env);

    await db.insert(providerAccounts).values({
      id,
      providerId: d.providerId,
      name: d.name,
      authType: d.authType,
      baseUrl: d.baseUrl || null,
      encryptedCredentials: encrypted,
      status: "active",
      priority: d.priority,
      weight: d.weight,
      customHeadersJson: d.customHeaders ? JSON.stringify(d.customHeaders) : null,
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "account.create",
      targetType: "provider_account",
      targetId: id,
      detail: { providerId: d.providerId, name: d.name },
    });

    return c.json({ id, providerId: d.providerId, name: d.name, status: "active" }, 201);
  });

  app.patch("/accounts/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = updateAccountSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid update payload", issues: parsed.error.issues } }, 400);
    }

    const db = getDb(c.env);
    const rows = await db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .limit(1);
    const existing = rows[0];
    if (!existing) {
      return c.json({ error: { message: "Account not found" } }, 404);
    }

    const d = parsed.data;
    if (
      d.baseUrl &&
      c.env.ALLOW_PRIVATE_UPSTREAM !== "true" &&
      isPrivateOrBlockedHostname(d.baseUrl)
    ) {
      return c.json({ error: { message: "Blocked baseUrl" } }, 400);
    }

    let encryptedCredentials = existing.encryptedCredentials;
    if (d.apiKey || d.accessToken || d.refreshToken || d.expiresAt) {
      const current = JSON.parse(
        await decryptSecret(existing.encryptedCredentials, c.env.ENCRYPTION_KEY),
      ) as DecryptedCredential;
      const updated: DecryptedCredential = {
        ...current,
        ...(d.apiKey ? { apiKey: d.apiKey } : {}),
        ...(d.accessToken ? { accessToken: d.accessToken } : {}),
        ...(d.refreshToken ? { refreshToken: d.refreshToken } : {}),
        ...(d.expiresAt ? { expiresAt: d.expiresAt } : {}),
      };
      encryptedCredentials = await encryptSecret(JSON.stringify(updated), c.env.ENCRYPTION_KEY);
    }

    await db
      .update(providerAccounts)
      .set({
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.baseUrl !== undefined ? { baseUrl: d.baseUrl || null } : {}),
        ...(d.priority !== undefined ? { priority: d.priority } : {}),
        ...(d.weight !== undefined ? { weight: d.weight } : {}),
        ...(d.status !== undefined
          ? { status: d.status, cooldownUntil: null, ...(d.status === "active" ? { lastErrorMessage: null } : {}) }
          : d.clearCooldown
            ? { cooldownUntil: null, lastErrorMessage: null, ...(existing.status === "cooldown" || existing.status === "error" ? { status: "active" } : {}) }
            : {}),
        encryptedCredentials,
        updatedAt: Date.now(),
      })
      .where(eq(providerAccounts.id, id));

    return c.json({ ok: true });
  });

  app.delete("/accounts/:id", async (c) => {
    const id = c.req.param("id");
    const db = getDb(c.env);
    await db.delete(providerAccounts).where(eq(providerAccounts.id, id));
    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "account.delete",
      targetType: "provider_account",
      targetId: id,
    });
    return c.json({ ok: true });
  });

  app.post("/accounts/:id/test", async (c) => {
    const id = c.req.param("id");
    const db = getDb(c.env);
    const rows = await db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .limit(1);
    const acc = rows[0];
    if (!acc) {
      return c.json({ error: { message: "Account not found" } }, 404);
    }

    if (acc.providerId !== "antigravity") {
      return c.json({
        ok: false,
        latencyMs: 0,
        message: `Provider '${acc.providerId}' is not supported; only antigravity is supported`,
      });
    }
    const adapter = antigravityAdapter;
    let creds = JSON.parse(
      await decryptSecret(acc.encryptedCredentials, c.env.ENCRYPTION_KEY),
    ) as DecryptedCredential;

    if (
      creds.refreshToken &&
      creds.expiresAt &&
      creds.expiresAt < Date.now() + 30_000 &&
      adapter.refreshCredentials
    ) {
      try {
        creds = await adapter.refreshCredentials(
          creds,
          {
            clientId: c.env.ANTIGRAVITY_OAUTH_CLIENT_ID,
            clientSecret: c.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET,
          },
          fetcher,
        );
        const reEncrypted = await encryptSecret(JSON.stringify(creds), c.env.ENCRYPTION_KEY);
        await db
          .update(providerAccounts)
          .set({ encryptedCredentials: reEncrypted, updatedAt: Date.now() })
          .where(eq(providerAccounts.id, id));
      } catch (err) {
        const message = err instanceof Error ? err.message : "OAuth credential refresh failed";
        await db
          .update(providerAccounts)
          .set({ lastErrorAt: Date.now(), lastErrorMessage: message.slice(0, 500), updatedAt: Date.now() })
          .where(eq(providerAccounts.id, id));
        return c.json({ ok: false, latencyMs: 0, message });
      }
    }

    const result = await adapter.testConnection(
      {
        id: acc.id,
        providerId: acc.providerId as ProviderId,
        name: acc.name,
        authType: acc.authType,
        baseUrl: acc.baseUrl,
        customHeaders: acc.customHeadersJson ? JSON.parse(acc.customHeadersJson) : undefined,
      },
      creds,
      fetcher,
    );

    await db
      .update(providerAccounts)
      .set({
        ...(result.ok
          ? { lastSuccessAt: Date.now(), lastErrorMessage: null }
          : { lastErrorAt: Date.now(), lastErrorMessage: result.message }),
        updatedAt: Date.now(),
      })
      .where(eq(providerAccounts.id, id));

    return c.json(result);
  });

  app.get("/accounts/:id/quota", async (c) => {
    const id = c.req.param("id");
    const force = c.req.query("force") === "1";
    const cacheKey = `antigravity:quota:v1:${id}`;

    if (!force && c.env.CONFIG_KV) {
      const cached = await c.env.CONFIG_KV.get(cacheKey, "json").catch(() => null);
      if (cached && typeof cached === "object") {
        return c.json({ ...(cached as Record<string, unknown>), cached: true });
      }
    }

    const db = getDb(c.env);
    const rows = await db
      .select()
      .from(providerAccounts)
      .where(eq(providerAccounts.id, id))
      .limit(1);
    const acc = rows[0];
    if (!acc) {
      return c.json({ error: { message: "Account not found" } }, 404);
    }

    if (acc.providerId !== "antigravity") {
      return c.json({ plan: "Unknown", quotas: {}, message: "Quota tracking is only supported for Antigravity" });
    }
    const adapter = antigravityAdapter;

    let creds = JSON.parse(
      await decryptSecret(acc.encryptedCredentials, c.env.ENCRYPTION_KEY),
    ) as DecryptedCredential;

    if (creds.refreshToken && creds.expiresAt && creds.expiresAt < Date.now() + 30_000) {
      try {
        creds = await adapter.refreshCredentials(
          creds,
          {
            clientId: c.env.ANTIGRAVITY_OAUTH_CLIENT_ID,
            clientSecret: c.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET,
          },
          fetcher,
        );
        const reEncrypted = await encryptSecret(JSON.stringify(creds), c.env.ENCRYPTION_KEY);
        await db
          .update(providerAccounts)
          .set({ encryptedCredentials: reEncrypted, updatedAt: Date.now() })
          .where(eq(providerAccounts.id, id));
      } catch (err) {
        const message = err instanceof Error ? err.message : "OAuth credential refresh failed";
        return c.json({ plan: "Unknown", quotas: {}, message }, 401);
      }
    }

    try {
      const quota = await adapter.fetchQuota(
        {
          id: acc.id,
          providerId: acc.providerId as ProviderId,
          name: acc.name,
          authType: acc.authType,
          baseUrl: acc.baseUrl,
          customHeaders: acc.customHeadersJson ? JSON.parse(acc.customHeadersJson) : undefined,
        },
        creds,
        fetcher,
      );
      const payload = { ...quota, fetchedAt: Date.now() };
      if (c.env.CONFIG_KV && Object.keys(quota.quotas).length > 0) {
        await c.env.CONFIG_KV.put(cacheKey, JSON.stringify(payload), {
          expirationTtl: 120,
        }).catch(() => {});
      }
      return c.json(payload);
    } catch (err) {
      return c.json(
        {
          plan: "Unknown",
          quotas: {},
          message: err instanceof Error ? err.message : "Failed to fetch quota",
        },
        502,
      );
    }
  });

  app.get("/oauth/antigravity/authorize", async (c) => {
    const clientId = c.env.ANTIGRAVITY_OAUTH_CLIENT_ID?.trim();
    if (!clientId) {
      return c.json(
        { error: { message: "ANTIGRAVITY_OAUTH_CLIENT_ID is not configured on gateway" } },
        500,
      );
    }

    const requestedRedirect = c.req.query("redirect_uri")?.trim();
    const callerOrigin = c.req.query("origin")?.trim();
    const isDefaultDesktopClient = clientId.startsWith("1071006060591-");
    const allowedOrigins = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);

    let redirectUri = "http://localhost:443/callback";
    let mode: "popup" | "loopback_paste" = "loopback_paste";

    if (requestedRedirect) {
      if (!isAllowedOAuthRedirect(requestedRedirect, allowedOrigins)) {
        return c.json({ error: { message: "Unsupported redirect_uri" } }, 400);
      }
      redirectUri = requestedRedirect;
      mode =
        isLoopbackUrl(redirectUri) && !redirectUri.startsWith("http://localhost:443/")
          ? "popup"
          : !isDefaultDesktopClient
            ? "popup"
            : "loopback_paste";
    } else if (callerOrigin) {
      const originIsLoopback = isLoopbackUrl(callerOrigin);
      if (originIsLoopback || (!isDefaultDesktopClient && isOriginAllowed(callerOrigin, allowedOrigins))) {
        redirectUri = `${callerOrigin.replace(/\/+$/, "")}/callback`;
        mode = "popup";
      }
    }

    const state = await signOAuthState(
      { nonce: crypto.randomUUID(), redirectUri, exp: Date.now() + 10 * 60_000 },
      c.env.ENCRYPTION_KEY,
    );

    const authParams = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      scope: ANTIGRAVITY_OAUTH_SCOPES.join(" "),
      state,
      access_type: "offline",
      prompt: "consent",
    });

    return c.json({
      authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`,
      state,
      redirectUri,
      mode,
    });
  });

  app.post("/oauth/antigravity/exchange", async (c) => {
    const clientId = c.env.ANTIGRAVITY_OAUTH_CLIENT_ID?.trim();
    const clientSecret = c.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      return c.json(
        { error: { message: "ANTIGRAVITY_OAUTH_CLIENT_ID/SECRET is not configured on gateway" } },
        500,
      );
    }

    const rawBody = await c.req.json().catch(() => null);
    const parsed = antigravityOAuthExchangeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid OAuth exchange payload", issues: parsed.error.issues } }, 400);
    }

    let code = parsed.data.code.trim();
    let state = parsed.data.state?.trim() || "";
    if (/^https?:\/\//i.test(code)) {
      try {
        const callbackUrl = new URL(code);
        const oauthErr = callbackUrl.searchParams.get("error");
        if (oauthErr) {
          return c.json(
            { error: { message: callbackUrl.searchParams.get("error_description") || oauthErr } },
            400,
          );
        }
        code = callbackUrl.searchParams.get("code")?.trim() || "";
        state = state || callbackUrl.searchParams.get("state")?.trim() || "";
      } catch {
        return c.json({ error: { message: "Invalid callback URL" } }, 400);
      }
    }

    if (!code || !state) {
      return c.json({ error: { message: "Missing authorization code or state" } }, 400);
    }

    const verifiedState = await verifyOAuthState(state, c.env.ENCRYPTION_KEY);
    if (!verifiedState) {
      return c.json({ error: { message: "Invalid or expired OAuth state. Please restart login." } }, 400);
    }

    const redirectUri = parsed.data.redirectUri || verifiedState.redirectUri;
    if (redirectUri !== verifiedState.redirectUri) {
      return c.json({ error: { message: "redirectUri mismatch" } }, 400);
    }

    const tokenRes = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => "");
      return c.json(
        { error: { message: `Google token exchange failed (${tokenRes.status}): ${errText.slice(0, 200)}` } },
        400,
      );
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    let email: string | undefined;
    try {
      const userRes = await fetcher("https://www.googleapis.com/oauth2/v1/userinfo?alt=json", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as { email?: string };
        email = userJson.email?.trim() || undefined;
      }
    } catch {
      // Optional userinfo enrichment
    }

    let projectId = "";
    let tierId = "legacy-tier";
    const metadata = { ideType: 9, platform: 5, pluginType: 2 };
    const loadHeaders = {
      authorization: `Bearer ${tokens.access_token}`,
      "content-type": "application/json",
      "user-agent": ANTIGRAVITY_IDE_UA,
    };

    try {
      const loadRes = await fetcher("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
        method: "POST",
        headers: loadHeaders,
        body: JSON.stringify({ metadata }),
      });
      if (loadRes.ok) {
        const loadData = (await loadRes.json()) as {
          cloudaicompanionProject?: string | { id?: string };
          allowedTiers?: Array<{ isDefault?: boolean; id?: string }>;
        };
        if (typeof loadData.cloudaicompanionProject === "string") {
          projectId = loadData.cloudaicompanionProject;
        } else if (loadData.cloudaicompanionProject?.id) {
          projectId = loadData.cloudaicompanionProject.id;
        }
        const defaultTier = loadData.allowedTiers?.find((t) => t.isDefault && t.id);
        if (defaultTier?.id) tierId = defaultTier.id.trim();
      }
    } catch {
      // Non-fatal: account still stores tokens cleanly
    }

    if (projectId) {
      const onboardPromise = fetcher("https://cloudcode-pa.googleapis.com/v1internal:onboardUser", {
        method: "POST",
        headers: loadHeaders,
        body: JSON.stringify({ tierId, metadata }),
      }).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(onboardPromise);
      } catch {
        void onboardPromise;
      }
    }

    const now = Date.now();
    const accountName = (parsed.data.name?.trim() || email || `antigravity-${crypto.randomUUID().slice(0, 8)}`).slice(
      0,
      100,
    );
    const credentials: DecryptedCredential = {
      accessToken: tokens.access_token,
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      expiresAt: now + (tokens.expires_in ?? 3600) * 1000,
      ...(projectId ? { projectId } : {}),
      ...(tokens.scope || email
        ? { extra: { ...(tokens.scope ? { scope: tokens.scope } : {}), ...(email ? { email } : {}) } }
        : {}),
    };
    const encrypted = await encryptSecret(JSON.stringify(credentials), c.env.ENCRYPTION_KEY);

    const db = getDb(c.env);
    const existing = email
      ? (
          await db
            .select({ id: providerAccounts.id })
            .from(providerAccounts)
            .where(and(eq(providerAccounts.providerId, "antigravity"), eq(providerAccounts.name, email)))
            .limit(1)
        )[0]
      : undefined;

    const accountId = existing?.id ?? crypto.randomUUID();
    if (existing) {
      await db
        .update(providerAccounts)
        .set({
          authType: "oauth2",
          encryptedCredentials: encrypted,
          status: "active",
          cooldownUntil: null,
          lastErrorMessage: null,
          metadataJson: JSON.stringify({ ...(email ? { email } : {}), projectId: projectId || null, source: "oauth" }),
          updatedAt: now,
        })
        .where(eq(providerAccounts.id, accountId));
    } else {
      await db.insert(providerAccounts).values({
        id: accountId,
        providerId: "antigravity",
        name: accountName,
        authType: "oauth2",
        baseUrl: null,
        encryptedCredentials: encrypted,
        status: "active",
        priority: parsed.data.priority,
        weight: parsed.data.weight,
        metadataJson: JSON.stringify({ ...(email ? { email } : {}), projectId: projectId || null, source: "oauth" }),
        createdAt: now,
        updatedAt: now,
      });
    }

    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "account.oauth_connect",
      targetType: "provider_account",
      targetId: accountId,
      detail: { providerId: "antigravity", name: accountName, updated: Boolean(existing) },
    });

    return c.json(
      {
        ok: true,
        updated: Boolean(existing),
        account: {
          id: accountId,
          providerId: "antigravity",
          name: accountName,
          email: email ?? null,
          projectId: projectId || null,
          status: "active",
        },
      },
      existing ? 200 : 201,
    );
  });

  app.post("/playground/chat", (c) =>
    executeGatewayCompletion(c, "openai", fetcher),
  );

  app.get("/api-keys", async (c) => {
    const db = getDb(c.env);
    const rows = await db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    return c.json({
      apiKeys: rows.map((k) => ({
        id: k.id,
        name: k.name,
        keyPrefix: k.keyPrefix,
        status: k.status,
        allowedModels: k.allowedModelsJson ? JSON.parse(k.allowedModelsJson) : null,
        allowedProviders: k.allowedProvidersJson ? JSON.parse(k.allowedProvidersJson) : null,
        rateLimitRpm: k.rateLimitRpm,
        usageLimitTokens: k.usageLimitTokens,
        totalTokensUsed: k.totalTokensUsed,
        lastUsedAt: k.lastUsedAt,
        expiresAt: k.expiresAt,
        createdAt: k.createdAt,
      })),
    });
  });

  app.post("/api-keys", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createApiKeySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid API key payload", issues: parsed.error.issues } }, 400);
    }

    const d = parsed.data;
    const { plaintextKey, keyPrefix, keyHash } = await generateApiKey();
    const id = crypto.randomUUID();
    const now = Date.now();
    const db = getDb(c.env);

    await db.insert(apiKeys).values({
      id,
      userId: c.get("admin")!.userId,
      name: d.name,
      keyPrefix,
      keyHash,
      status: "active",
      allowedModelsJson: d.allowedModels ? JSON.stringify(d.allowedModels) : null,
      allowedProvidersJson: d.allowedProviders ? JSON.stringify(d.allowedProviders) : null,
      rateLimitRpm: d.rateLimitRpm ?? null,
      usageLimitTokens: d.usageLimitTokens ?? null,
      expiresAt: d.expiresAt ?? null,
      createdAt: now,
    });

    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "apikey.create",
      targetType: "api_key",
      targetId: id,
      detail: { name: d.name, keyPrefix },
    });

    return c.json({ id, name: d.name, keyPrefix, plaintextKey, createdAt: now }, 201);
  });

  app.patch("/api-keys/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = updateApiKeySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid API key update payload", issues: parsed.error.issues } }, 400);
    }

    const db = getDb(c.env);
    const rows = await db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
    if (!rows[0]) {
      return c.json({ error: { message: "API key not found" } }, 404);
    }

    const d = parsed.data;
    await db
      .update(apiKeys)
      .set({
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.status !== undefined ? { status: d.status } : {}),
        ...(d.allowedModels !== undefined
          ? { allowedModelsJson: d.allowedModels ? JSON.stringify(d.allowedModels) : null }
          : {}),
        ...(d.allowedProviders !== undefined
          ? { allowedProvidersJson: d.allowedProviders ? JSON.stringify(d.allowedProviders) : null }
          : {}),
        ...(d.rateLimitRpm !== undefined ? { rateLimitRpm: d.rateLimitRpm } : {}),
        ...(d.usageLimitTokens !== undefined ? { usageLimitTokens: d.usageLimitTokens } : {}),
        ...(d.expiresAt !== undefined ? { expiresAt: d.expiresAt } : {}),
      })
      .where(eq(apiKeys.id, id));

    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "apikey.update",
      targetType: "api_key",
      targetId: id,
      detail: { ...d },
    });

    return c.json({ ok: true });
  });

  app.post("/api-keys/:id/revoke", async (c) => {
    const id = c.req.param("id");
    const db = getDb(c.env);
    await db.update(apiKeys).set({ status: "revoked" }).where(eq(apiKeys.id, id));
    return c.json({ ok: true });
  });

  app.delete("/api-keys/:id", async (c) => {
    const id = c.req.param("id");
    const db = getDb(c.env);
    await db.delete(apiKeys).where(eq(apiKeys.id, id));
    return c.json({ ok: true });
  });

  app.get("/combos", async (c) => {
    const db = getDb(c.env);
    const rows = await db.select().from(combos).orderBy(desc(combos.updatedAt));
    return c.json({
      combos: rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        routingStrategy: row.routingStrategy,
        members: JSON.parse(row.membersJson) as Array<{ model: string; weight?: number }>,
        enabled: row.enabled,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      })),
    });
  });

  app.post("/combos", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createComboSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid combo payload", issues: parsed.error.issues } }, 400);
    }

    const db = getDb(c.env);
    const d = parsed.data;
    const existing = await db.select({ id: combos.id }).from(combos).where(eq(combos.slug, d.slug)).limit(1);
    if (existing[0]) {
      return c.json({ error: { message: `Combo slug '${d.slug}' already exists` } }, 409);
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    await db.insert(combos).values({
      id,
      name: d.name,
      slug: d.slug,
      routingStrategy: d.routingStrategy,
      membersJson: JSON.stringify(d.members),
      enabled: d.enabled,
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "combo.create",
      targetType: "combo",
      targetId: id,
      detail: { name: d.name, slug: d.slug, routingStrategy: d.routingStrategy },
    });

    return c.json(
      {
        combo: {
          id,
          name: d.name,
          slug: d.slug,
          routingStrategy: d.routingStrategy,
          members: d.members,
          enabled: d.enabled,
          createdAt: now,
          updatedAt: now,
        },
      },
      201,
    );
  });

  app.patch("/combos/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null);
    const parsed = updateComboSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid combo update payload", issues: parsed.error.issues } }, 400);
    }

    const db = getDb(c.env);
    const existing = (await db.select().from(combos).where(eq(combos.id, id)).limit(1))[0];
    if (!existing) {
      return c.json({ error: { message: "Combo not found" } }, 404);
    }

    const d = parsed.data;
    if (d.slug && d.slug !== existing.slug) {
      const clash = await db.select({ id: combos.id }).from(combos).where(eq(combos.slug, d.slug)).limit(1);
      if (clash[0]) {
        return c.json({ error: { message: `Combo slug '${d.slug}' already exists` } }, 409);
      }
    }

    await db
      .update(combos)
      .set({
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.slug !== undefined ? { slug: d.slug } : {}),
        ...(d.routingStrategy !== undefined ? { routingStrategy: d.routingStrategy } : {}),
        ...(d.members !== undefined ? { membersJson: JSON.stringify(d.members) } : {}),
        ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(combos.id, id));

    return c.json({ ok: true });
  });

  app.delete("/combos/:id", async (c) => {
    const id = c.req.param("id");
    const db = getDb(c.env);
    await db.delete(combos).where(eq(combos.id, id));
    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "combo.delete",
      targetType: "combo",
      targetId: id,
    });
    return c.json({ ok: true });
  });

  app.post("/translator/preview", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = translatorPreviewSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid translator payload", issues: parsed.error.issues } }, 400);
    }

    const { sourceFormat, targetFormat, body: rawReq, targetModel, projectId } = parsed.data;
    const canonical =
      sourceFormat === "openai" ? fromOpenAIRequest(rawReq) : fromAnthropicRequest(rawReq);
    const resolvedModel = antigravityAdapter.resolveModelId(targetModel || canonical.model || "gemini-2.5-flash");

    let targetPayload: Record<string, unknown>;
    if (targetFormat === "openai") {
      targetPayload = toOpenAIRequest(canonical, targetModel || canonical.model);
    } else if (targetFormat === "anthropic") {
      targetPayload = toAnthropicRequest(canonical, targetModel || canonical.model);
    } else {
      const geminiPayload = toGeminiRequest({ ...canonical, model: resolvedModel });
      targetPayload = {
        project: projectId || "oryx-preview-project",
        model: resolvedModel,
        request: geminiPayload,
        userAgent: "antigravity",
        requestId: `oryx_preview_${crypto.randomUUID().slice(0, 8)}`,
      };
    }

    return c.json({
      sourceFormat,
      targetFormat,
      resolvedModel,
      canonical,
      openaiIntermediate: toOpenAIRequest(canonical, targetModel || canonical.model),
      targetPayload,
    });
  });

  app.get("/models", async (c) => {
    const db = getDb(c.env);
    const forceRefresh = c.req.query("refresh") === "1";
    const result = await fetchLiveModels(c.env, db, fetcher, forceRefresh);
    return c.json({
      models: result.models.map((m) => ({ ...m, available: true })),
      source: result.source,
      error: result.error,
    });
  });

  app.get("/logs", async (c) => {
    const db = getDb(c.env);
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50)));
    const logs = await db
      .select()
      .from(usageLogs)
      .orderBy(desc(usageLogs.createdAt))
      .limit(limit);
    const accountIds = [...new Set(logs.map((l) => l.accountId).filter((x): x is string => Boolean(x)))];
    const nameMap = new Map<string, string>();
    if (accountIds.length > 0) {
      const accs = await db
        .select({ id: providerAccounts.id, name: providerAccounts.name })
        .from(providerAccounts)
        .where(inArray(providerAccounts.id, accountIds));
      for (const a of accs) nameMap.set(a.id, a.name);
    }
    return c.json({
      logs: logs.map((l) => ({
        ...l,
        accountName: l.accountId ? nameMap.get(l.accountId) ?? null : null,
      })),
    });
  });

  app.get("/settings/routing", async (c) => {
    const db = getDb(c.env);
    const [settings, accounts] = await Promise.all([
      getRoutingSettings(c.env),
      db
        .select({
          id: providerAccounts.id,
          name: providerAccounts.name,
          status: providerAccounts.status,
          cooldownUntil: providerAccounts.cooldownUntil,
        })
        .from(providerAccounts),
    ]);

    let state: { cursor: number; stickyAccountId: string | null; consecutiveCount: number } = {
      cursor: 0,
      stickyAccountId: null,
      consecutiveCount: 0,
    };
    if (c.env.COORDINATOR) {
      try {
        const stub = c.env.COORDINATOR.get(c.env.COORDINATOR.idFromName("global"));
        const res = await stub.fetch("https://coordinator/round-robin/status?key=antigravity");
        if (res.ok) state = (await res.json()) as typeof state;
      } catch {
        // Non-fatal
      }
    }

    const now = Date.now();
    const stickyAccountName = state.stickyAccountId
      ? accounts.find((a) => a.id === state.stickyAccountId)?.name ?? null
      : null;

    return c.json({
      settings,
      state: { ...state, stickyAccountName },
      stats: {
        totalAccounts: accounts.length,
        activeAccounts: accounts.filter((a) => a.status === "active").length,
        cooldownAccounts: accounts.filter((a) => a.cooldownUntil && a.cooldownUntil > now).length,
      },
    });
  });

  app.put("/settings/routing", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = routingSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: "Invalid routing settings", issues: parsed.error.issues } },
        400,
      );
    }

    const saved = await saveRoutingSettings(c.env, parsed.data);
    const db = getDb(c.env);
    await recordAuditLog(db, {
      userId: c.get("admin")?.userId,
      action: "routing.settings.update",
      targetType: "routing_settings",
      detail: { ...saved },
    });
    return c.json({ ok: true, settings: saved });
  });

  app.post("/settings/routing/reset", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { clearCooldowns?: boolean };
    if (c.env.COORDINATOR) {
      try {
        const stub = c.env.COORDINATOR.get(c.env.COORDINATOR.idFromName("global"));
        await stub.fetch("https://coordinator/round-robin/reset", {
          method: "POST",
          body: JSON.stringify({ key: "antigravity" }),
        });
      } catch {
        // Non-fatal
      }
    }

    let clearedCooldowns = 0;
    if (body.clearCooldowns) {
      const db = getDb(c.env);
      const res = await db
        .update(providerAccounts)
        .set({ cooldownUntil: null, updatedAt: Date.now() })
        .where(sql`${providerAccounts.cooldownUntil} IS NOT NULL`);
      clearedCooldowns = res.meta?.changes ?? 0;
    }

    return c.json({ ok: true, clearedCooldowns });
  });

  app.get("/usage/stats", async (c) => {
    const db = getDb(c.env);
    const rawPeriod = (c.req.query("period") ?? "today").trim();
    const validPeriods: UsagePeriod[] = ["today", "24h", "7d", "30d", "60d", "all"];
    const period: UsagePeriod = validPeriods.includes(rawPeriod as UsagePeriod)
      ? (rawPeriod as UsagePeriod)
      : "today";
    const tzOffset = Number(c.req.query("tzOffset") ?? 0);
    const stats = await getUsageStats(
      db,
      period,
      Number.isFinite(tzOffset) ? Math.max(-840, Math.min(840, tzOffset)) : 0,
    );
    return c.json(stats);
  });

  app.get("/usage/details", async (c) => {
    const db = getDb(c.env);
    const page = Math.max(1, Number(c.req.query("page") ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(c.req.query("pageSize") ?? 20) || 20));
    const q = c.req.query("q")?.trim() || undefined;
    const startRaw = c.req.query("startDate")?.trim();
    const endRaw = c.req.query("endDate")?.trim();
    const startParsed = startRaw ? Date.parse(startRaw) : NaN;
    const endParsed = endRaw ? Date.parse(endRaw) : NaN;
    const result = await getUsageDetails(db, {
      page,
      pageSize,
      q,
      startMs: Number.isFinite(startParsed) ? startParsed : undefined,
      endMs: Number.isFinite(endParsed) ? endParsed : undefined,
    });
    return c.json(result);
  });

  return app;
}

function normalize9RouterProvider(raw: string): ProviderId | null {
  const parsed = providerIdSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

function normalize9RouterAuthType(raw: string | undefined, hasApiKey: boolean): AuthType {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "oauth" || v === "oauth2") return "oauth2";
  if (v === "apikey" || v === "api_key") return "api_key";
  if (v === "aws_sigv4" || v === "service_account") return v;
  return hasApiKey ? "api_key" : "oauth2";
}

function parseTimestampMs(raw: string | number | null | undefined): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

function isAllowedOAuthRedirect(raw: string, allowedOrigins: string[]): boolean {
  try {
    const u = new URL(raw);
    if (isLoopbackUrl(raw)) return u.pathname === "/callback";
    return u.pathname === "/callback" && isOriginAllowed(u.origin, allowedOrigins);
  } catch {
    return false;
  }
}

async function hmacSignHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(input: string): string {
  return btoa(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  return atob(padded);
}

async function signOAuthState(
  payload: { nonce: string; redirectUri: string; exp: number },
  secret: string,
): Promise<string> {
  const encoded = toBase64Url(JSON.stringify(payload));
  const sig = await hmacSignHex(secret, encoded);
  return `${encoded}.${sig}`;
}

async function verifyOAuthState(
  token: string,
  secret: string,
): Promise<{ nonce: string; redirectUri: string; exp: number } | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts as [string, string];
  const expected = await hmacSignHex(secret, encoded);
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  if (diff !== 0) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(encoded)) as {
      nonce?: string;
      redirectUri?: string;
      exp?: number;
    };
    if (!parsed.nonce || !parsed.redirectUri || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return { nonce: parsed.nonce, redirectUri: parsed.redirectUri, exp: parsed.exp };
  } catch {
    return null;
  }
}
