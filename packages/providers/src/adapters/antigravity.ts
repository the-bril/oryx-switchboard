import { fromGeminiResponse, parseGeminiSseStream, toGeminiRequest } from "@oryx/adapters";
import type {
  CanonicalRequest,
  CanonicalResponse,
  CanonicalStreamEvent,
  DecryptedCredential,
  ModelDefinition,
  ProviderId,
  ProviderMetadata,
} from "@oryx/shared";
import type {
  BuiltUpstreamRequest,
  OAuthRefreshConfig,
  ProviderAccountContext,
  ProviderAdapter,
  ProviderConnectionTestResult,
} from "../interface.js";

const ANTIGRAVITY_USER_AGENT = "antigravity/hub/2.33.0 darwin/arm64";

const ANTIGRAVITY_ALIASES: Record<string, string> = {
  "antigravity/claude-sonnet-4-5": "claude-sonnet-4-5",
  "antigravity/claude-opus-4-5": "claude-opus-4-5-thinking",
  "antigravity/gemini-2.5-pro": "gemini-2.5-pro",
  "antigravity/gemini-2.5-flash": "gemini-2.5-flash",
  "antigravity/gemini-4-hydrogen": "gemini-4-hydrogen-high",
};

export class AntigravityAdapter implements ProviderAdapter {
  public readonly id: ProviderId = "antigravity";
  public readonly metadata: ProviderMetadata;
  private readonly models: ModelDefinition[];

  constructor(metadata: ProviderMetadata, models: ModelDefinition[]) {
    this.metadata = metadata;
    this.models = models;
  }

  getDefaultModels(): ModelDefinition[] {
    return this.models;
  }

  resolveModelId(requestedModel: string): string {
    if (ANTIGRAVITY_ALIASES[requestedModel]) return ANTIGRAVITY_ALIASES[requestedModel];
    return requestedModel.replace(/^antigravity\//, "");
  }

  buildRequest(
    request: CanonicalRequest,
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
  ): BuiltUpstreamRequest {
    const base = (account.baseUrl || this.metadata.defaultBaseUrl).replace(/\/+$/, "");
    const resolvedModel = this.resolveModelId(request.model);
    const geminiPayload = toGeminiRequest(request);
    // Gemini 3+ / Hydrogen via Antigravity requires thoughtSignature on first functionCall per model turn
    if (Array.isArray(geminiPayload.contents)) {
      for (const turn of geminiPayload.contents as { role?: string; parts?: Record<string, unknown>[] }[]) {
        if (turn.role !== "model" || !Array.isArray(turn.parts)) continue;
        let signed = false;
        for (const p of turn.parts) {
          if (p.functionCall && !signed) {
            signed = true;
            if (!p.thoughtSignature) p.thoughtSignature = "skip_thought_signature_validator";
          }
        }
      }
    }
    const envelope = {
      project: credentials.projectId || "default",
      model: resolvedModel,
      request: geminiPayload,
      userAgent: "antigravity",
      requestId: `oryx_${crypto.randomUUID()}`,
    };

    const endpoint = request.stream
      ? `${base}/v1internal:streamGenerateContent?alt=sse`
      : `${base}/v1internal:generateContent`;

    const token = credentials.accessToken ?? credentials.apiKey ?? "";
    return {
      url: endpoint,
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "user-agent": ANTIGRAVITY_USER_AGENT,
        ...(account.customHeaders ?? {}),
      },
      body: JSON.stringify(envelope),
    };
  }

  parseResponse(body: Record<string, unknown>, model: string): CanonicalResponse {
    const inner =
      body.response && typeof body.response === "object"
        ? (body.response as Record<string, unknown>)
        : body;
    return fromGeminiResponse(inner, model);
  }

  parseStream(stream: ReadableStream<Uint8Array>, model: string): ReadableStream<CanonicalStreamEvent> {
    return parseGeminiSseStream(stream, model);
  }

  async refreshCredentials(
    credentials: DecryptedCredential,
    config: OAuthRefreshConfig,
    fetcher: typeof fetch,
  ): Promise<DecryptedCredential> {
    if (!credentials.refreshToken) {
      throw new Error("Antigravity account has no refresh token");
    }
    const clientId = config.clientId || credentials.extra?.clientId;
    const clientSecret = config.clientSecret || credentials.extra?.clientSecret;
    if (!clientId) {
      throw new Error("ANTIGRAVITY_OAUTH_CLIENT_ID is not configured");
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credentials.refreshToken,
      client_id: clientId,
    });
    if (clientSecret) body.set("client_secret", clientSecret);

    const res = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`OAuth token refresh failed (${res.status}): ${errText.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      access_token: string;
      expires_in?: number;
      refresh_token?: string;
    };
    return {
      ...credentials,
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? credentials.refreshToken,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    };
  }

  private async fetchModelsPayload(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<{ ok: true; status: number; models: Record<string, unknown> } | { ok: false; status: number; text: string }> {
    const base = (account.baseUrl || this.metadata.defaultBaseUrl).replace(/\/+$/, "");
    const token = credentials.accessToken ?? credentials.apiKey ?? "";
    const res = await fetcher(`${base}/v1internal:fetchAvailableModels`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "user-agent": ANTIGRAVITY_USER_AGENT,
        ...(account.customHeaders ?? {}),
      },
      body: JSON.stringify({ project: credentials.projectId || "default" }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, status: res.status, text };
    }
    const data = (await res.json().catch(() => ({}))) as { models?: Record<string, unknown> };
    return {
      ok: true,
      status: res.status,
      models: data.models && typeof data.models === "object" ? data.models : {},
    };
  }

  async fetchModels(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<ModelDefinition[]> {
    const res = await this.fetchModelsPayload(account, credentials, fetcher);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    }
    return Object.entries(res.models).map(([id, raw]) => {
      const info = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const contextWindow =
        typeof info.maxTokens === "number"
          ? info.maxTokens
          : typeof info.inputTokenLimit === "number"
            ? info.inputTokenLimit
            : 1048576;
      const maxOutputTokens =
        typeof info.maxOutputTokens === "number"
          ? info.maxOutputTokens
          : typeof info.outputTokenLimit === "number"
            ? info.outputTokenLimit
            : 65536;
      const reasoning = Boolean(
        info.supportsThinking ??
          info.thinking ??
          (id.includes("thinking") || id.includes("pro") || id.includes("claude") || id.includes("hydrogen")),
      );
      return {
        id,
        displayName: typeof info.displayName === "string" && info.displayName.trim() ? info.displayName : id,
        providerId: "antigravity",
        contextWindow,
        maxOutputTokens,
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
        capabilities: {
          streaming: true,
          toolCalling: true,
          reasoning,
          vision: info.supportsImages !== false,
          jsonMode: true,
        },
      };
    });
  }

  async fetchQuota(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<{
    plan: string;
    quotas: Record<
      string,
      {
        displayName: string;
        used: number;
        total: number;
        remainingPercentage: number;
        resetAt: string | null;
      }
    >;
    message?: string;
  }> {
    const base = (account.baseUrl || this.metadata.defaultBaseUrl).replace(/\/+$/, "");
    const token = credentials.accessToken ?? credentials.apiKey ?? "";
    const headers = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "antigravity/hub/2.33.0 darwin/arm64",
      "x-client-name": "antigravity",
      "x-client-version": "2.33.0",
      ...(account.customHeaders ?? {}),
    };

    // 1. Load tier & project metadata (best-effort)
    let projectId = credentials.projectId || null;
    let plan = "Unknown";
    let paidTierId: string | undefined;
    try {
      const loadRes = await fetcher("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
        method: "POST",
        headers,
        body: JSON.stringify({
          metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" },
          mode: 1,
        }),
      });
      if (loadRes.ok) {
        const sub = (await loadRes.json().catch(() => null)) as {
          cloudaicompanionProject?: string | { id?: string };
          currentTier?: { name?: string };
          paidTier?: { id?: string };
        } | null;
        if (typeof sub?.cloudaicompanionProject === "string" && sub.cloudaicompanionProject) {
          projectId = sub.cloudaicompanionProject;
        } else if (
          sub?.cloudaicompanionProject &&
          typeof sub.cloudaicompanionProject === "object" &&
          sub.cloudaicompanionProject.id
        ) {
          projectId = sub.cloudaicompanionProject.id;
        }
        if (sub?.currentTier?.name) plan = sub.currentTier.name;
        paidTierId = sub?.paidTier?.id;
      }
    } catch {
      // Optional subscription check
    }

    // 2. Fetch models + quota summary concurrently
    const bodyJson = JSON.stringify(projectId ? { project: projectId } : {});
    const [modelsRes, summaryRes] = await Promise.all([
      fetcher(`${base}/v1internal:fetchAvailableModels`, { method: "POST", headers, body: bodyJson }),
      fetcher(`${base}/v1internal:retrieveUserQuotaSummary`, {
        method: "POST",
        headers,
        body: bodyJson,
      }).catch(() => null),
    ]);

    if (modelsRes.status === 401) {
      return { plan, quotas: {}, message: "Antigravity quota authentication expired." };
    }
    if (modelsRes.status === 403) {
      return { plan, quotas: {}, message: "Antigravity quota API access forbidden." };
    }
    if (!modelsRes.ok) {
      const txt = await modelsRes.text().catch(() => "");
      throw new Error(`Antigravity quota error (${modelsRes.status}): ${txt.slice(0, 160)}`);
    }

    const quotas: Record<
      string,
      { displayName: string; used: number; total: number; remainingPercentage: number; resetAt: string | null }
    > = {};

    const modelsJson = (await modelsRes.json().catch(() => ({}))) as {
      models?: Record<
        string,
        {
          displayName?: string;
          isInternal?: boolean;
          quotaInfo?: { remainingFraction?: number; resetTime?: string };
        }
      >;
    };

    const isPaid = Boolean(paidTierId && paidTierId !== "free-tier");
    if (modelsJson.models && (isPaid || !summaryRes?.ok)) {
      for (const [modelId, info] of Object.entries(modelsJson.models)) {
        if (!info?.quotaInfo || info.isInternal) continue;
        const frac = Number(info.quotaInfo.remainingFraction ?? 0);
        if (!Number.isFinite(frac)) continue;
        const remainingPercentage = Math.max(0, Math.min(100, Math.round(frac * 1000) / 10));
        const used = Math.max(0, 1000 - Math.round(1000 * frac));
        quotas[modelId] = {
          displayName: info.displayName || modelId,
          used,
          total: 1000,
          remainingPercentage,
          resetAt: info.quotaInfo.resetTime ?? null,
        };
      }
    }

    // 3. Parse summary buckets (Gemini 5h/Weekly, Argon 5h/Weekly, Claude & GPT 5h/Weekly)
    if (summaryRes?.ok) {
      const summaryJson = (await summaryRes.json().catch(() => null)) as {
        groups?: Array<{ displayName?: string; buckets?: Array<Record<string, unknown>> }>;
        quotaSummary?: { groups?: Array<{ displayName?: string; buckets?: Array<Record<string, unknown>> }> };
      } | null;
      const groups = summaryJson?.groups ?? summaryJson?.quotaSummary?.groups ?? [];
      const matchers = [
        {
          pattern: /argon/i,
          weekly: { key: "gemini_argon_weekly", displayName: "Gemini 4 Argon (Weekly)" },
          session: { key: "gemini_argon_session", displayName: "Gemini 4 Argon (5h)" },
        },
        {
          pattern: /gemini/i,
          weekly: { key: "gemini_weekly", displayName: "Gemini (Weekly)" },
          session: { key: "gemini_session", displayName: "Gemini (5h)" },
        },
        {
          pattern: /claude|gpt/i,
          weekly: { key: "claude_gpt_weekly", displayName: "Claude & GPT (Weekly)" },
          session: { key: "claude_gpt_session", displayName: "Claude & GPT (5h)" },
        },
      ];

      for (const grp of groups) {
        const groupName = grp?.displayName ?? "";
        for (const bucket of grp?.buckets ?? []) {
          const win = String(bucket.window ?? "").toLowerCase();
          const label = `${bucket.bucketId ?? ""} ${bucket.displayName ?? ""}`.toLowerCase();
          const isWeekly = win === "weekly" || label.includes("weekly");
          const isSession =
            win === "5h" ||
            win === "daily" ||
            label.includes("five hour") ||
            label.includes("5h") ||
            label.includes("daily");
          if ((!isWeekly && !isSession) || (bucket.disabled === true && isWeekly)) continue;
          const frac = bucket.disabled === true ? 0 : Number(bucket.remainingFraction);
          if (!Number.isFinite(frac)) continue;

          for (const m of matchers) {
            if (!m.pattern.test(groupName)) continue;
            const target = isWeekly ? m.weekly : m.session;
            if (quotas[target.key]) break;
            quotas[target.key] = {
              displayName: target.displayName,
              used: Math.max(0, 1000 - Math.round(1000 * frac)),
              total: 1000,
              remainingPercentage: Math.max(0, Math.min(100, Math.round(frac * 1000) / 10)),
              resetAt: typeof bucket.resetTime === "string" ? bucket.resetTime : null,
            };
            break;
          }
        }
      }
    }

    return { plan, quotas };
  }

  async testConnection(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<ProviderConnectionTestResult> {
    const started = Date.now();
    try {
      const res = await this.fetchModelsPayload(account, credentials, fetcher);
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        return {
          ok: false,
          latencyMs,
          statusCode: res.status,
          message: `HTTP ${res.status}: ${res.text.slice(0, 200)}`,
        };
      }
      const discoveredModels = Object.keys(res.models);
      return {
        ok: true,
        latencyMs,
        statusCode: res.status,
        message: `Antigravity connected (${discoveredModels.length} models)`,
        discoveredModels,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : "Network error",
      };
    }
  }
}
