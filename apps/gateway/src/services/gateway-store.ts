import {
  and,
  apiKeys,
  asc,
  auditLogs,
  createDatabase,
  desc,
  eq,
  gte,
  inArray,
  like,
  lt,
  lte,
  models,
  or,
  providerAccounts,
  sessions,
  sql,
  usageLogs,
  users,
  type OryxDatabase,
} from "@oryx/database";
import { antigravityAdapter } from "@oryx/providers";
import type { RoutableAccount } from "@oryx/router";
import {
  decryptSecret,
  encryptSecret,
  routingSettingsSchema,
  type DecryptedCredential,
  type ModelDefinition,
  type ProviderId,
  type RoutingSettings,
} from "@oryx/shared";
import type { GatewayBindings, UsageQueueMessage } from "../env.js";

const ROUTING_SETTINGS_KV_KEY = "oryx:routing:settings:v1";
const DEFAULT_ROUTING_SETTINGS: RoutingSettings = {
  strategy: "round_robin",
  stickyRoundRobinLimit: 1,
  maxRetries: 8,
};
// Fallback in-memory cache when CONFIG_KV is absent (e.g., local vitest runs)
let fallbackRoutingSettings: RoutingSettings = { ...DEFAULT_ROUTING_SETTINGS };

export async function getRoutingSettings(env: GatewayBindings): Promise<RoutingSettings> {
  if (env.CONFIG_KV) {
    try {
      const raw = await env.CONFIG_KV.get(ROUTING_SETTINGS_KV_KEY, "json");
      if (raw) {
        const parsed = routingSettingsSchema.safeParse(raw);
        if (parsed.success) return parsed.data;
      }
    } catch {
      // Fall through to default
    }
  }
  return fallbackRoutingSettings;
}

export async function saveRoutingSettings(
  env: GatewayBindings,
  input: RoutingSettings,
): Promise<RoutingSettings> {
  const parsed = routingSettingsSchema.parse(input);
  fallbackRoutingSettings = parsed;
  if (env.CONFIG_KV) {
    await env.CONFIG_KV.put(ROUTING_SETTINGS_KV_KEY, JSON.stringify(parsed));
  }
  return parsed;
}

export function getDb(env: GatewayBindings): OryxDatabase {
  return createDatabase(env.DB);
}

export async function listActiveAccounts(db: OryxDatabase): Promise<RoutableAccount[]> {
  const rows = await db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.status, "active"))
    .orderBy(asc(providerAccounts.priority), asc(providerAccounts.id));

  return rows.map((r) => {
    const lastUsed = Math.max(r.lastSuccessAt ?? 0, r.lastErrorAt ?? 0);
    return {
      id: r.id,
      providerId: r.providerId as ProviderId,
      name: r.name,
      authType: r.authType,
      baseUrl: r.baseUrl,
      status: r.status,
      priority: r.priority,
      weight: r.weight,
      cooldownUntil: r.cooldownUntil,
      totalRequests: r.totalRequests,
      failedRequests: r.failedRequests,
      lastUsedAt: lastUsed > 0 ? lastUsed : null,
      encryptedCredentials: r.encryptedCredentials,
      customHeaders: r.customHeadersJson ? (JSON.parse(r.customHeadersJson) as Record<string, string>) : undefined,
    };
  });
}

export async function recordUsageLog(
  env: GatewayBindings,
  ctx: { waitUntil?(p: Promise<unknown>): void } | undefined,
  entry: UsageQueueMessage,
): Promise<void> {
  if (env.USAGE_QUEUE) {
    try {
      await env.USAGE_QUEUE.send(entry);
      return;
    } catch {
      // Fallback to direct DB insert if queue send fails locally
    }
  }
  const db = getDb(env);
  const work = persistUsageBatch(db, [entry]);
  if (ctx?.waitUntil) ctx.waitUntil(work);
  else await work;
}

export async function persistUsageBatch(
  db: OryxDatabase,
  entries: UsageQueueMessage[],
): Promise<void> {
  if (entries.length === 0) return;
  for (const e of entries) {
    await db.insert(usageLogs).values({
      id: e.id,
      apiKeyId: e.apiKeyId,
      providerId: e.providerId,
      accountId: e.accountId,
      model: e.model,
      requestedModel: e.requestedModel,
      apiFormat: e.apiFormat,
      routingStrategy: e.routingStrategy,
      statusCode: e.statusCode,
      errorType: e.errorType,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      cachedTokens: e.cachedTokens,
      reasoningTokens: e.reasoningTokens,
      estimatedCostUsd: e.estimatedCostUsd,
      durationMs: e.durationMs,
      ttftMs: e.ttftMs,
      createdAt: e.createdAt,
    });
    const totalTokens = e.inputTokens + e.outputTokens;
    if (e.apiKeyId && totalTokens > 0) {
      await db
        .update(apiKeys)
        .set({
          totalTokensUsed: sql`${apiKeys.totalTokensUsed} + ${totalTokens}`,
          lastUsedAt: e.createdAt,
        })
        .where(eq(apiKeys.id, e.apiKeyId));
    }
  }
}

export async function recordAuditLog(
  db: OryxDatabase,
  entry: {
    userId?: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    detail?: Record<string, unknown>;
    ipAddress?: string | null;
  },
): Promise<void> {
  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    userId: entry.userId ?? null,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    detailJson: entry.detail ? JSON.stringify(entry.detail) : null,
    ipAddress: entry.ipAddress ?? null,
    createdAt: Date.now(),
  });
}

export async function runScheduledMaintenance(env: GatewayBindings): Promise<{
  clearedSessions: number;
  releasedCooldowns: number;
}> {
  const db = getDb(env);
  const now = Date.now();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db
    .update(providerAccounts)
    .set({ cooldownUntil: null, updatedAt: now })
    .where(lt(providerAccounts.cooldownUntil, now));

  const recentLogs = await db
    .select()
    .from(usageLogs)
    .orderBy(desc(usageLogs.createdAt))
    .limit(500);

  if (env.ARTIFACTS_R2 && recentLogs.length > 0) {
    const dayKey = new Date(now).toISOString().slice(0, 10);
    await env.ARTIFACTS_R2.put(
      `usage-snapshots/${dayKey}.json`,
      JSON.stringify({ generatedAt: now, count: recentLogs.length, logs: recentLogs }),
    );
  }

  return { clearedSessions: 0, releasedCooldowns: 0 };
}

export async function getUserCount(db: OryxDatabase): Promise<number> {
  const rows = await db.select({ id: users.id }).from(users).limit(1);
  return rows.length;
}

export async function listCustomModels(db: OryxDatabase) {
  return db.select().from(models).where(eq(models.enabled, true));
}

const LIVE_MODELS_KV_KEY = "antigravity:models:v2";

export async function fetchLiveModels(
  env: GatewayBindings,
  db: OryxDatabase,
  fetcher: typeof fetch = fetch,
  forceRefresh = false,
): Promise<{ models: ModelDefinition[]; source: "live" | "cache" | "none"; error?: string }> {
  if (!forceRefresh && env.CONFIG_KV) {
    try {
      const cached = await env.CONFIG_KV.get<ModelDefinition[]>(LIVE_MODELS_KV_KEY, "json");
      if (Array.isArray(cached) && cached.length > 0) {
        return { models: cached, source: "cache" };
      }
    } catch {
      // Ignore KV cache read errors
    }
  }

  const adapter = antigravityAdapter;
  if (!adapter.fetchModels) {
    return { models: [], source: "none", error: "Antigravity adapter missing fetchModels" };
  }

  const candidates = await db
    .select()
    .from(providerAccounts)
    .where(eq(providerAccounts.status, "active"))
    .orderBy(desc(providerAccounts.lastSuccessAt), asc(providerAccounts.priority))
    .limit(8);

  if (candidates.length === 0) {
    return { models: [], source: "none", error: "No active Antigravity account connected" };
  }

  let lastError: string | undefined;
  for (const acc of candidates) {
    try {
      let creds = JSON.parse(
        await decryptSecret(acc.encryptedCredentials, env.ENCRYPTION_KEY),
      ) as DecryptedCredential;

      if (
        creds.refreshToken &&
        creds.expiresAt &&
        creds.expiresAt < Date.now() + 30_000 &&
        adapter.refreshCredentials
      ) {
        creds = await adapter.refreshCredentials(
          creds,
          {
            clientId: env.ANTIGRAVITY_OAUTH_CLIENT_ID,
            clientSecret: env.ANTIGRAVITY_OAUTH_CLIENT_SECRET,
          },
          fetcher,
        );
        const reEncrypted = await encryptSecret(JSON.stringify(creds), env.ENCRYPTION_KEY);
        await db
          .update(providerAccounts)
          .set({ encryptedCredentials: reEncrypted, updatedAt: Date.now() })
          .where(eq(providerAccounts.id, acc.id));
      }

      const liveModels = await adapter.fetchModels(
        {
          id: acc.id,
          providerId: "antigravity",
          name: acc.name,
          authType: acc.authType,
          baseUrl: acc.baseUrl,
          customHeaders: acc.customHeadersJson ? JSON.parse(acc.customHeadersJson) : undefined,
        },
        creds,
        fetcher,
      );

      if (liveModels.length > 0) {
        if (env.CONFIG_KV) {
          await env.CONFIG_KV.put(LIVE_MODELS_KV_KEY, JSON.stringify(liveModels), {
            expirationTtl: 60,
          }).catch(() => {});
        }
        return { models: liveModels, source: "live" };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Failed to fetch models";
    }
  }

  return { models: [], source: "none", error: lastError ?? "Unable to fetch models from active accounts" };
}

export type UsagePeriod = "today" | "24h" | "7d" | "30d" | "60d" | "all";

export function estimateUsageCost(
  model: string,
  inputTokens: number,
  cachedTokens: number,
  outputTokens: number,
  recordedCostUsd = 0,
): { inputCost: number; cachedCost: number; outputCost: number; totalCost: number } {
  const m = model.toLowerCase();
  // Rates per 1M tokens (USD)
  let inRate = 0.5;
  let outRate = 2.0;
  if (m.includes("opus")) {
    inRate = 15.0;
    outRate = 75.0;
  } else if (m.includes("sonnet") || m.includes("claude")) {
    inRate = 3.0;
    outRate = 15.0;
  } else if (m.includes("pro") || m.includes("hydrogen")) {
    inRate = 1.25;
    outRate = 5.0;
  } else if (m.includes("flash-lite")) {
    inRate = 0.075;
    outRate = 0.3;
  } else if (m.includes("flash")) {
    inRate = 0.15;
    outRate = 0.6;
  }

  const uncachedInput = Math.max(0, inputTokens - cachedTokens);
  const inputCost = (uncachedInput / 1_000_000) * inRate;
  const cachedCost = (cachedTokens / 1_000_000) * (inRate * 0.25);
  const outputCost = (outputTokens / 1_000_000) * outRate;
  const computed = inputCost + cachedCost + outputCost;
  const totalCost = recordedCostUsd > 0 ? recordedCostUsd : computed;
  return { inputCost, cachedCost, outputCost, totalCost };
}

function getPeriodStartMs(period: UsagePeriod, tzOffsetMin = 0): number | null {
  const now = Date.now();
  if (period === "all") return null;
  if (period === "24h") return now - 24 * 3600_000;
  if (period === "7d") return now - 7 * 24 * 3600_000;
  if (period === "30d") return now - 30 * 24 * 3600_000;
  if (period === "60d") return now - 60 * 24 * 3600_000;
  // "today": midnight in caller's timezone (tzOffsetMin matches Date.getTimezoneOffset())
  const offsetMs = tzOffsetMin * 60_000;
  const localNow = new Date(now - offsetMs);
  localNow.setUTCHours(0, 0, 0, 0);
  return localNow.getTime() + offsetMs;
}

async function loadAccountAndKeyNames(
  db: OryxDatabase,
  accountIds: string[],
  apiKeyIds: string[],
): Promise<{
  accountNames: Map<string, string>;
  keyInfo: Map<string, { name: string; keyPrefix: string }>;
}> {
  const accountNames = new Map<string, string>();
  for (let i = 0; i < accountIds.length; i += 80) {
    const chunk = accountIds.slice(i, i + 80);
    const rows = await db
      .select({ id: providerAccounts.id, name: providerAccounts.name })
      .from(providerAccounts)
      .where(inArray(providerAccounts.id, chunk));
    for (const r of rows) accountNames.set(r.id, r.name);
  }

  const keyInfo = new Map<string, { name: string; keyPrefix: string }>();
  for (let i = 0; i < apiKeyIds.length; i += 80) {
    const chunk = apiKeyIds.slice(i, i + 80);
    const rows = await db
      .select({ id: apiKeys.id, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix })
      .from(apiKeys)
      .where(inArray(apiKeys.id, chunk));
    for (const r of rows) keyInfo.set(r.id, { name: r.name, keyPrefix: r.keyPrefix });
  }

  return { accountNames, keyInfo };
}

interface UsageBucketItem {
  rawModel: string;
  provider: string;
  accountName?: string;
  connectionId?: string | null;
  keyName?: string;
  apiKeyMasked?: string | null;
  endpoint?: string;
  requests: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  cost: number;
  inputCost: number;
  cachedCost: number;
  outputCost: number;
  lastUsed: number;
}

function accumulateBucket(
  map: Record<string, UsageBucketItem>,
  key: string,
  base: Omit<
    UsageBucketItem,
    "requests" | "promptTokens" | "cachedTokens" | "completionTokens" | "cost" | "inputCost" | "cachedCost" | "outputCost" | "lastUsed"
  >,
  row: {
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    createdAt: number;
  },
  costs: { inputCost: number; cachedCost: number; outputCost: number; totalCost: number },
) {
  let item = map[key];
  if (!item) {
    item = {
      ...base,
      requests: 0,
      promptTokens: 0,
      cachedTokens: 0,
      completionTokens: 0,
      cost: 0,
      inputCost: 0,
      cachedCost: 0,
      outputCost: 0,
      lastUsed: row.createdAt,
    };
    map[key] = item;
  }
  item.requests += 1;
  item.promptTokens += row.inputTokens;
  item.cachedTokens += row.cachedTokens;
  item.completionTokens += row.outputTokens;
  item.cost += costs.totalCost;
  item.inputCost += costs.inputCost;
  item.cachedCost += costs.cachedCost;
  item.outputCost += costs.outputCost;
  if (row.createdAt > item.lastUsed) item.lastUsed = row.createdAt;
}

export async function getUsageStats(
  db: OryxDatabase,
  period: UsagePeriod,
  tzOffsetMin = 0,
) {
  const sinceMs = getPeriodStartMs(period, tzOffsetMin);
  // ponytail: caps in-memory aggregation at 5,000 rows per period; move to SQL GROUP BY if traffic grows beyond this
  const rows = await db
    .select()
    .from(usageLogs)
    .where(sinceMs !== null ? gte(usageLogs.createdAt, sinceMs) : undefined)
    .orderBy(desc(usageLogs.createdAt))
    .limit(5000);

  const uniqueAccountIds = [...new Set(rows.map((r) => r.accountId).filter((x): x is string => Boolean(x)))];
  const uniqueKeyIds = [...new Set(rows.map((r) => r.apiKeyId).filter((x): x is string => Boolean(x)))];
  const { accountNames, keyInfo } = await loadAccountAndKeyNames(db, uniqueAccountIds, uniqueKeyIds);

  let totalPromptTokens = 0;
  let totalCachedTokens = 0;
  let totalCompletionTokens = 0;
  let totalReasoningTokens = 0;
  let totalCost = 0;
  let errorRequests = 0;
  let totalDurationMs = 0;

  const byModel: Record<string, UsageBucketItem> = {};
  const byAccount: Record<string, UsageBucketItem> = {};
  const byApiKey: Record<string, UsageBucketItem> = {};
  const byEndpoint: Record<string, UsageBucketItem> = {};
  const seriesMap = new Map<
    string,
    { label: string; sortKey: number; requests: number; inputTokens: number; outputTokens: number; cost: number }
  >();

  const hourly = period === "today" || period === "24h";
  const offsetMs = tzOffsetMin * 60_000;

  for (const r of rows) {
    const costs = estimateUsageCost(
      r.model,
      r.inputTokens,
      r.cachedTokens,
      r.outputTokens,
      r.estimatedCostUsd,
    );

    totalPromptTokens += r.inputTokens;
    totalCachedTokens += r.cachedTokens;
    totalCompletionTokens += r.outputTokens;
    totalReasoningTokens += r.reasoningTokens;
    totalCost += costs.totalCost;
    totalDurationMs += r.durationMs;
    if (r.statusCode >= 400) errorRequests += 1;

    const modelKey = `${r.model} (${r.providerId})`;
    accumulateBucket(byModel, modelKey, { rawModel: r.model, provider: r.providerId }, r, costs);

    const accName = r.accountId
      ? accountNames.get(r.accountId) ?? `Account ${r.accountId.slice(0, 8)}`
      : "Unassigned";
    const accKey = `${r.accountId ?? "none"}::${r.model}`;
    accumulateBucket(
      byAccount,
      accKey,
      {
        rawModel: r.model,
        provider: r.providerId,
        connectionId: r.accountId,
        accountName: accName,
      },
      r,
      costs,
    );

    const keyMeta = r.apiKeyId ? keyInfo.get(r.apiKeyId) : undefined;
    const keyName = r.apiKeyId ? keyMeta?.name ?? `Key ${r.apiKeyId.slice(0, 8)}` : "Playground (Session)";
    const apiKeyMasked = r.apiKeyId ? keyMeta?.keyPrefix ?? null : null;
    const apiKeyKey = `${r.apiKeyId ?? "playground"}::${r.model}`;
    accumulateBucket(
      byApiKey,
      apiKeyKey,
      {
        rawModel: r.model,
        provider: r.providerId,
        keyName,
        apiKeyMasked,
      },
      r,
      costs,
    );

    const endpoint = r.apiFormat === "anthropic" ? "/v1/messages" : "/v1/chat/completions";
    const endpointKey = `${endpoint}::${r.model}`;
    accumulateBucket(
      byEndpoint,
      endpointKey,
      {
        rawModel: r.model,
        provider: r.providerId,
        endpoint,
      },
      r,
      costs,
    );

    const localDate = new Date(r.createdAt - offsetMs);
    const bucketSortKey = hourly
      ? Date.UTC(
          localDate.getUTCFullYear(),
          localDate.getUTCMonth(),
          localDate.getUTCDate(),
          localDate.getUTCHours(),
        )
      : Date.UTC(localDate.getUTCFullYear(), localDate.getUTCMonth(), localDate.getUTCDate());
    const label = hourly
      ? `${String(localDate.getUTCHours()).padStart(2, "0")}:00`
      : `${String(localDate.getUTCMonth() + 1).padStart(2, "0")}/${String(localDate.getUTCDate()).padStart(2, "0")}`;

    let bucket = seriesMap.get(String(bucketSortKey));
    if (!bucket) {
      bucket = { label, sortKey: bucketSortKey, requests: 0, inputTokens: 0, outputTokens: 0, cost: 0 };
      seriesMap.set(String(bucketSortKey), bucket);
    }
    bucket.requests += 1;
    bucket.inputTokens += r.inputTokens;
    bucket.outputTokens += r.outputTokens;
    bucket.cost += costs.totalCost;
  }

  const series = [...seriesMap.values()]
    .sort((a, b) => a.sortKey - b.sortKey)
    .map(({ label, requests, inputTokens, outputTokens, cost }) => ({
      label,
      requests,
      inputTokens,
      outputTokens,
      cost,
    }));

  const recentRequests = rows.slice(0, 30).map((r) => ({
    id: r.id,
    model: r.model,
    provider: r.providerId,
    status: r.statusCode < 400 ? "ok" : "error",
    statusCode: r.statusCode,
    promptTokens: r.inputTokens,
    completionTokens: r.outputTokens,
    durationMs: r.durationMs,
    ttftMs: r.ttftMs,
    timestamp: r.createdAt,
  }));

  return {
    period,
    totalRequests: rows.length,
    errorRequests,
    avgDurationMs: rows.length > 0 ? Math.round(totalDurationMs / rows.length) : 0,
    totalPromptTokens,
    totalCachedTokens,
    totalCompletionTokens,
    totalReasoningTokens,
    totalCost,
    series,
    recentRequests,
    byModel,
    byAccount,
    byApiKey,
    byEndpoint,
  };
}

export async function getUsageDetails(
  db: OryxDatabase,
  opts: {
    page: number;
    pageSize: number;
    q?: string;
    startMs?: number;
    endMs?: number;
  },
) {
  const filters = [];
  if (opts.startMs !== undefined) filters.push(gte(usageLogs.createdAt, opts.startMs));
  if (opts.endMs !== undefined) filters.push(lte(usageLogs.createdAt, opts.endMs));
  if (opts.q?.trim()) {
    const pattern = `%${opts.q.trim()}%`;
    filters.push(
      or(
        like(usageLogs.model, pattern),
        like(usageLogs.requestedModel, pattern),
        like(usageLogs.errorType, pattern),
      ),
    );
  }
  const whereClause = filters.length > 0 ? and(...filters) : undefined;
  const offset = (opts.page - 1) * opts.pageSize;

  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(usageLogs)
      .where(whereClause)
      .orderBy(desc(usageLogs.createdAt))
      .limit(opts.pageSize)
      .offset(offset),
    db.select({ count: sql<number>`count(*)` }).from(usageLogs).where(whereClause),
  ]);

  const uniqueAccountIds = [...new Set(rows.map((r) => r.accountId).filter((x): x is string => Boolean(x)))];
  const uniqueKeyIds = [...new Set(rows.map((r) => r.apiKeyId).filter((x): x is string => Boolean(x)))];
  const { accountNames, keyInfo } = await loadAccountAndKeyNames(db, uniqueAccountIds, uniqueKeyIds);

  const totalItems = Number(countRows[0]?.count ?? rows.length);
  return {
    details: rows.map((r) => {
      const costs = estimateUsageCost(
        r.model,
        r.inputTokens,
        r.cachedTokens,
        r.outputTokens,
        r.estimatedCostUsd,
      );
      const keyMeta = r.apiKeyId ? keyInfo.get(r.apiKeyId) : undefined;
      return {
        id: r.id,
        timestamp: r.createdAt,
        provider: r.providerId,
        model: r.model,
        requestedModel: r.requestedModel,
        endpoint: r.apiFormat === "anthropic" ? "/v1/messages" : "/v1/chat/completions",
        apiFormat: r.apiFormat,
        routingStrategy: r.routingStrategy,
        accountId: r.accountId,
        accountName: r.accountId
          ? accountNames.get(r.accountId) ?? `Account ${r.accountId.slice(0, 8)}`
          : null,
        apiKeyName: r.apiKeyId ? keyMeta?.name ?? `Key ${r.apiKeyId.slice(0, 8)}` : "Playground",
        apiKeyPrefix: keyMeta?.keyPrefix ?? null,
        status: r.statusCode < 400 ? "success" : "error",
        statusCode: r.statusCode,
        errorType: r.errorType,
        tokens: {
          inputTokens: r.inputTokens,
          cachedTokens: r.cachedTokens,
          reasoningTokens: r.reasoningTokens,
          outputTokens: r.outputTokens,
        },
        latency: {
          ttft: r.ttftMs ?? 0,
          total: r.durationMs,
        },
        cost: costs.totalCost,
      };
    }),
    pagination: {
      page: opts.page,
      pageSize: opts.pageSize,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / opts.pageSize)),
    },
  };
}
