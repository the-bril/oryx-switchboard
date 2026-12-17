import {
  encodeAnthropicSseStream,
  encodeOpenAISseStream,
  fromAnthropicRequest,
  fromOpenAIRequest,
  toAnthropicResponse,
  toOpenAIResponse,
} from "@oryx/adapters";
import { checkApiKeyPolicy } from "@oryx/auth";
import { combos, eq, providerAccounts, sql } from "@oryx/database";
import { executeGatewayRequest, parseModelTarget } from "@oryx/router";
import {
  anthropicMessagesRequestSchema,
  createLogger,
  openAIChatRequestSchema,
  OryxError,
  type CanonicalStreamEvent,
} from "@oryx/shared";
import { Hono, type Context } from "hono";
import type { GatewayBindings } from "../env.js";
import { requireApiKey, type AppVariables } from "../middleware/auth.js";
import {
  estimateUsageCost,
  fetchLiveModels,
  getDb,
  getRoutingSettings,
  listActiveAccounts,
  recordUsageLog,
} from "../services/gateway-store.js";

const log = createLogger("oryx-gateway:v1");
let localFallbackCursor = 0;

async function pickRoundRobinState(
  env: GatewayBindings,
  key: string,
  stickyLimit: number,
): Promise<{ cursor: number; stickyAccountId: string | null }> {
  if (!env.COORDINATOR) {
    const cursor = localFallbackCursor;
    localFallbackCursor += 1;
    return { cursor, stickyAccountId: null };
  }
  try {
    const stub = env.COORDINATOR.get(env.COORDINATOR.idFromName("global"));
    const res = await stub.fetch("https://coordinator/round-robin/pick", {
      method: "POST",
      body: JSON.stringify({ key, stickyLimit }),
    });
    const data = (await res.json()) as {
      cursor?: number;
      stickyAccountId?: string | null;
    };
    return {
      cursor: data.cursor ?? 0,
      stickyAccountId: data.stickyAccountId ?? null,
    };
  } catch {
    const cursor = localFallbackCursor;
    localFallbackCursor += 1;
    return { cursor, stickyAccountId: null };
  }
}

async function commitRoundRobinAccount(
  env: GatewayBindings,
  key: string,
  accountId: string,
  stickyLimit: number,
  attempts: number,
): Promise<void> {
  if (!env.COORDINATOR) return;
  try {
    const stub = env.COORDINATOR.get(env.COORDINATOR.idFromName("global"));
    await stub.fetch("https://coordinator/round-robin/commit", {
      method: "POST",
      body: JSON.stringify({ key, accountId, stickyLimit, attempts }),
    });
  } catch {
    // Non-fatal
  }
}

function tapCanonicalStreamForUsage(
  source: ReadableStream<CanonicalStreamEvent>,
  onComplete: (stats: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    ttftMs: number | null;
  }) => void,
  startedAt: number,
): ReadableStream<CanonicalStreamEvent> {
  let inputTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let ttftMs: number | null = null;
  let reported = false;
  const reportOnce = () => {
    if (reported) return;
    reported = true;
    onComplete({ inputTokens, outputTokens, reasoningTokens, ttftMs });
  };

  return source.pipeThrough(
    new TransformStream<CanonicalStreamEvent, CanonicalStreamEvent>({
      transform(ev, controller) {
        if (
          ttftMs === null &&
          (ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "tool_use_start")
        ) {
          ttftMs = Date.now() - startedAt;
        }
        if (ev.type === "message_start" && typeof ev.inputTokens === "number") {
          inputTokens = Math.max(inputTokens, ev.inputTokens);
        }
        if (ev.type === "message_delta" && ev.usage) {
          if (typeof ev.usage.inputTokens === "number") {
            inputTokens = Math.max(inputTokens, ev.usage.inputTokens);
          }
          if (typeof ev.usage.outputTokens === "number") {
            outputTokens = Math.max(outputTokens, ev.usage.outputTokens);
          }
          if (typeof ev.usage.reasoningTokens === "number") {
            reasoningTokens = Math.max(reasoningTokens, ev.usage.reasoningTokens);
          }
        }
        controller.enqueue(ev);
      },
      flush() {
        reportOnce();
      },
    }),
  );
}

export async function executeGatewayCompletion(
  c: Context<{ Bindings: GatewayBindings; Variables: AppVariables }>,
  format: "openai" | "anthropic",
  fetcher: typeof fetch = fetch,
) {
  const startedAt = Date.now();
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody) {
    return c.json({ error: { message: "Invalid JSON body", type: "invalid_request_error" } }, 400);
  }

  const parsedSchema =
    format === "openai"
      ? openAIChatRequestSchema.safeParse(rawBody)
      : anthropicMessagesRequestSchema.safeParse(rawBody);

  if (!parsedSchema.success) {
    return c.json(
      {
        error: {
          message: "Request validation failed",
          type: "invalid_request_error",
          details: parsedSchema.error.issues,
        },
      },
      400,
    );
  }

  const canonicalReq =
    format === "openai"
      ? fromOpenAIRequest(parsedSchema.data as Record<string, unknown>)
      : fromAnthropicRequest(parsedSchema.data as Record<string, unknown>);

  const apiKey = c.get("apiKey") ?? null;
  const db = getDb(c.env);

  // Resolve virtual combo slug (e.g. "coding-auto" or "combo/coding-auto") to an ordered list of target models
  const requestedSlug = canonicalReq.model.replace(/^combo\//, "");
  const matchedComboRows = await db
    .select()
    .from(combos)
    .where(eq(combos.slug, requestedSlug))
    .limit(1);
  const matchedCombo = matchedComboRows[0];

  if (matchedCombo && !matchedCombo.enabled) {
    return c.json(
      { error: { message: `Combo '${matchedCombo.slug}' is disabled`, type: "invalid_request_error" } },
      400,
    );
  }

  let candidateModels: string[] = [canonicalReq.model];
  if (matchedCombo && matchedCombo.enabled) {
    const rawMembers = JSON.parse(matchedCombo.membersJson) as Array<{ model: string; weight?: number }>;
    const memberModels = rawMembers.map((m) => m.model).filter(Boolean);
    if (memberModels.length === 0) {
      return c.json(
        { error: { message: `Combo '${matchedCombo.slug}' has no target models`, type: "invalid_request_error" } },
        400,
      );
    }
    if (matchedCombo.routingStrategy === "round_robin" && memberModels.length > 1) {
      const rrCombo = await pickRoundRobinState(c.env, `combo:${matchedCombo.slug}`, 1);
      const start = rrCombo.cursor % memberModels.length;
      candidateModels = [...memberModels.slice(start), ...memberModels.slice(0, start)];
    } else {
      candidateModels = memberModels;
    }
  }

  const routingSettings = await getRoutingSettings(c.env);
  const usesRoundRobin =
    routingSettings.strategy === "round_robin" ||
    routingSettings.strategy === "weighted_round_robin";

  let execCtx: { waitUntil?(p: Promise<unknown>): void } | undefined;
  try {
    execCtx = c.executionCtx;
  } catch {
    execCtx = undefined;
  }

  const accounts = await listActiveAccounts(db);
  let lastComboErr: unknown = null;
  let lastTargetModel = candidateModels[0]!;

  for (const modelCandidate of candidateModels) {
    lastTargetModel = modelCandidate;
    const target = parseModelTarget(modelCandidate);
    const resolvedProvider = target.providerId ?? "antigravity";

    if (apiKey) {
      const policy = checkApiKeyPolicy(
        {
          status: "active",
          allowedModels: apiKey.allowedModels,
          allowedProviders: apiKey.allowedProviders,
          expiresAt: null,
          usageLimitTokens: apiKey.usageLimitTokens,
          totalTokensUsed: apiKey.totalTokensUsed,
        },
        { model: modelCandidate, providerId: resolvedProvider },
      );

      if (!policy.allowed) {
        if (matchedCombo && modelCandidate !== candidateModels[candidateModels.length - 1]) {
          continue;
        }
        return c.json({ error: { message: policy.reason, type: "permission_error" } }, policy.status as 403);
      }
    }

    const rrKey = resolvedProvider ?? "antigravity";
    const rrState = usesRoundRobin
      ? await pickRoundRobinState(c.env, rrKey, routingSettings.stickyRoundRobinLimit)
      : { cursor: 0, stickyAccountId: null };

    try {
      const result = await executeGatewayRequest({
        accounts,
        request: { ...canonicalReq, model: modelCandidate },
        encryptionKey: c.env.ENCRYPTION_KEY,
        strategy: routingSettings.strategy,
        roundRobinCursor: rrState.cursor,
        stickyAccountId: rrState.stickyAccountId ?? undefined,
        maxRetries: routingSettings.maxRetries,
        oauthClientId: c.env.ANTIGRAVITY_OAUTH_CLIENT_ID,
        oauthClientSecret: c.env.ANTIGRAVITY_OAUTH_CLIENT_SECRET,
        fetcher,
        signal: c.req.raw.signal,
        hooks: {
          async onAccountSuccess(accountId) {
            await db
              .update(providerAccounts)
              .set({
                totalRequests: sql`${providerAccounts.totalRequests} + 1`,
                lastSuccessAt: Date.now(),
                cooldownUntil: null,
                updatedAt: Date.now(),
              })
              .where(eq(providerAccounts.id, accountId));
          },
          async onAccountFailure(accountId, cooldownUntil, errorMessage) {
            await db
              .update(providerAccounts)
              .set({
                totalRequests: sql`${providerAccounts.totalRequests} + 1`,
                failedRequests: sql`${providerAccounts.failedRequests} + 1`,
                cooldownUntil,
                lastErrorAt: Date.now(),
                lastErrorMessage: errorMessage.slice(0, 500),
                updatedAt: Date.now(),
              })
              .where(eq(providerAccounts.id, accountId));
          },
          async onCredentialsRefreshed(accountId, encryptedCredentials) {
            await db
              .update(providerAccounts)
              .set({ encryptedCredentials, updatedAt: Date.now() })
              .where(eq(providerAccounts.id, accountId));
          },
        },
      });

      if (usesRoundRobin) {
        const commitWork = commitRoundRobinAccount(
          c.env,
          rrKey,
          result.accountId,
          routingSettings.stickyRoundRobinLimit,
          result.attempts,
        );
        if (execCtx?.waitUntil) execCtx.waitUntil(commitWork);
        else await commitWork;
      }

      if (result.stream) {
        const tapped = tapCanonicalStreamForUsage(
          result.eventStream,
          (stats) => {
            void recordUsageLog(c.env, execCtx, {
              id: crypto.randomUUID(),
              apiKeyId: apiKey?.id ?? null,
              providerId: result.providerId,
              accountId: result.accountId,
              model: result.resolvedModel,
              requestedModel: canonicalReq.model,
              apiFormat: format,
              routingStrategy: matchedCombo ? `combo:${matchedCombo.routingStrategy}` : routingSettings.strategy,
              statusCode: 200,
              errorType: null,
              inputTokens: stats.inputTokens,
              outputTokens: stats.outputTokens,
              cachedTokens: 0,
              reasoningTokens: stats.reasoningTokens,
              estimatedCostUsd: estimateUsageCost(
                result.resolvedModel,
                stats.inputTokens,
                0,
                stats.outputTokens,
              ).totalCost,
              durationMs: Date.now() - startedAt,
              ttftMs: stats.ttftMs,
              createdAt: Date.now(),
            });
          },
          startedAt,
        );

        const sseBytes =
          format === "openai"
            ? encodeOpenAISseStream(tapped, result.resolvedModel)
            : encodeAnthropicSseStream(tapped, result.resolvedModel);

        return new Response(sseBytes, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "x-oryx-provider": result.providerId,
            "x-oryx-account": result.accountId,
            "x-oryx-strategy": matchedCombo ? `combo:${matchedCombo.routingStrategy}` : routingSettings.strategy,
          },
        });
      }

      await recordUsageLog(c.env, execCtx, {
        id: crypto.randomUUID(),
        apiKeyId: apiKey?.id ?? null,
        providerId: result.providerId,
        accountId: result.accountId,
        model: result.resolvedModel,
        requestedModel: canonicalReq.model,
        apiFormat: format,
        routingStrategy: matchedCombo ? `combo:${matchedCombo.routingStrategy}` : routingSettings.strategy,
        statusCode: 200,
        errorType: null,
        inputTokens: result.response.usage.inputTokens,
        outputTokens: result.response.usage.outputTokens,
        cachedTokens: result.response.usage.cachedTokens ?? 0,
        reasoningTokens: result.response.usage.reasoningTokens ?? 0,
        estimatedCostUsd: estimateUsageCost(
          result.resolvedModel,
          result.response.usage.inputTokens,
          result.response.usage.cachedTokens ?? 0,
          result.response.usage.outputTokens,
        ).totalCost,
        durationMs: Date.now() - startedAt,
        ttftMs: null,
        createdAt: Date.now(),
      });

      const payload =
        format === "openai"
          ? toOpenAIResponse(result.response)
          : toAnthropicResponse(result.response);

      return c.json(payload, 200, {
        "x-oryx-provider": result.providerId,
        "x-oryx-account": result.accountId,
        "x-oryx-strategy": matchedCombo ? `combo:${matchedCombo.routingStrategy}` : routingSettings.strategy,
      });
    } catch (err) {
      lastComboErr = err;
      if (matchedCombo && modelCandidate !== candidateModels[candidateModels.length - 1]) {
        continue;
      }
      break;
    }
  }

  const oryxErr =
    lastComboErr instanceof OryxError
      ? lastComboErr
      : new OryxError(lastComboErr instanceof Error ? lastComboErr.message : "Gateway failure", { status: 500 });

  const failTarget = parseModelTarget(lastTargetModel);
  log.error("Gateway request failed", {
    model: canonicalReq.model,
    status: oryxErr.status,
    code: oryxErr.code,
    msg: oryxErr.message,
  });

  await recordUsageLog(c.env, execCtx, {
    id: crypto.randomUUID(),
    apiKeyId: apiKey?.id ?? null,
    providerId: failTarget.providerId ?? "antigravity",
    accountId: null,
    model: failTarget.modelId,
    requestedModel: canonicalReq.model,
    apiFormat: format,
    routingStrategy: matchedCombo ? `combo:${matchedCombo.routingStrategy}` : routingSettings.strategy,
    statusCode: oryxErr.status,
    errorType: oryxErr.code,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    estimatedCostUsd: 0,
    durationMs: Date.now() - startedAt,
    ttftMs: null,
    createdAt: Date.now(),
  });

  return c.json(
    {
      error: {
        message: oryxErr.message,
        type: oryxErr.code,
        code: oryxErr.upstreamCode ?? oryxErr.code,
      },
    },
    oryxErr.status as 400 | 401 | 403 | 404 | 429 | 500 | 502 | 503,
  );
}

export function createV1Routes(fetcher: typeof fetch = fetch) {
  const app = new Hono<{ Bindings: GatewayBindings; Variables: AppVariables }>();
  app.use("*", requireApiKey);

  app.get("/models", async (c) => {
    const db = getDb(c.env);
    const apiKey = c.get("apiKey")!;
    if (
      apiKey.allowedProviders &&
      apiKey.allowedProviders.length > 0 &&
      !apiKey.allowedProviders.includes("antigravity")
    ) {
      return c.json({ object: "list", data: [] });
    }

    const [liveRes, comboRows] = await Promise.all([
      fetchLiveModels(c.env, db, fetcher),
      db.select().from(combos).where(eq(combos.enabled, true)),
    ]);
    const liveModels = liveRes.models;
    const data: Record<string, unknown>[] = [];
    for (const cRow of comboRows) {
      const slug = cRow.slug;
      if (
        apiKey.allowedModels &&
        apiKey.allowedModels.length > 0 &&
        !apiKey.allowedModels.includes(slug) &&
        !apiKey.allowedModels.includes(`combo/${slug}`)
      ) {
        continue;
      }
      data.push({
        id: slug,
        object: "model",
        created: Math.floor(cRow.createdAt / 1000),
        owned_by: "oryx-combo",
        routing_strategy: cRow.routingStrategy,
      });
    }
    for (const m of liveModels) {
      const qualifiedId = `${m.providerId}/${m.id}`;
      if (
        apiKey.allowedModels &&
        apiKey.allowedModels.length > 0 &&
        !apiKey.allowedModels.includes(m.id) &&
        !apiKey.allowedModels.includes(qualifiedId)
      ) {
        continue;
      }
      data.push({
        id: qualifiedId,
        object: "model",
        created: 1735689600,
        owned_by: m.providerId,
        context_window: m.contextWindow,
        capabilities: m.capabilities,
      });
    }

    return c.json({ object: "list", data });
  });

  app.post("/chat/completions", (c) => executeGatewayCompletion(c, "openai", fetcher));
  app.post("/messages", (c) => executeGatewayCompletion(c, "anthropic", fetcher));

  return app;
}
