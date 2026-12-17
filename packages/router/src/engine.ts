import {
  categorizeUpstreamStatus,
  decryptSecret,
  encryptSecret,
  OryxError,
  type CanonicalRequest,
  type CanonicalResponse,
  type CanonicalStreamEvent,
  type DecryptedCredential,
  type ProviderId,
  type RoutingStrategy,
} from "@oryx/shared";
import { antigravityAdapter, type ProviderAdapter } from "@oryx/providers";
import { orderAccounts, parseModelTarget, type RoutableAccount } from "./selection.js";

export interface AccountStateHooks {
  onAccountSuccess(accountId: string): Promise<void>;
  onAccountFailure(accountId: string, cooldownUntil: number | null, errorMessage: string): Promise<void>;
  onCredentialsRefreshed?(accountId: string, encryptedCredentials: string): Promise<void>;
}

export interface GatewayExecutionOptions {
  accounts: RoutableAccount[];
  request: CanonicalRequest;
  encryptionKey: string;
  strategy?: RoutingStrategy;
  roundRobinCursor?: number;
  stickyAccountId?: string;
  maxRetries?: number;
  oauthClientId?: string;
  oauthClientSecret?: string;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  hooks?: AccountStateHooks;
}

export type GatewayExecutionResult =
  | {
      stream: false;
      providerId: ProviderId;
      accountId: string;
      resolvedModel: string;
      response: CanonicalResponse;
      attempts: number;
    }
  | {
      stream: true;
      providerId: ProviderId;
      accountId: string;
      resolvedModel: string;
      eventStream: ReadableStream<CanonicalStreamEvent>;
      attempts: number;
    };

export async function executeGatewayRequest(
  opts: GatewayExecutionOptions,
): Promise<GatewayExecutionResult> {
  const fetcher = opts.fetcher ?? fetch;
  const maxRetries = opts.maxRetries ?? 8;
  const parsed = parseModelTarget(opts.request.model);

  let targetProvider = parsed.providerId ?? null;
  let candidateAccounts = targetProvider
    ? opts.accounts.filter((a) => a.providerId === targetProvider)
    : opts.accounts.filter((a) => a.providerId === "antigravity");

  if (candidateAccounts.length === 0 && !targetProvider) {
    throw new OryxError(
      `No active provider accounts found for model '${opts.request.model}'`,
      { status: 404, code: "MODEL_NOT_FOUND" },
    );
  }

  if (candidateAccounts.length === 0 && targetProvider) {
    throw new OryxError(
      `No configured accounts for provider '${targetProvider}'`,
      { status: 503, code: "NO_PROVIDER_ACCOUNTS" },
    );
  }

  const ordered = orderAccounts(candidateAccounts, {
    strategy: opts.strategy ?? "round_robin",
    roundRobinCursor: opts.roundRobinCursor,
    stickyAccountId: opts.stickyAccountId,
  });

  if (ordered.length === 0) {
    throw new OryxError("All matching provider accounts are disabled or in cooldown", {
      status: 503,
      code: "ALL_ACCOUNTS_COOLDOWN",
      retryable: true,
    });
  }

  let lastError: OryxError | null = null;
  let attempts = 0;

  for (const account of ordered.slice(0, maxRetries + 1)) {
    attempts += 1;
    if (account.providerId !== "antigravity") {
      throw new OryxError(`Provider '${account.providerId}' is not supported`, {
        status: 400,
        code: "UNSUPPORTED_PROVIDER",
      });
    }
    const adapter: ProviderAdapter = antigravityAdapter;
    const resolvedModel = adapter.resolveModelId
      ? adapter.resolveModelId(parsed.modelId)
      : parsed.modelId;

    let credentials = JSON.parse(
      await decryptSecret(account.encryptedCredentials, opts.encryptionKey),
    ) as DecryptedCredential;

    // Refresh expired OAuth credentials proactively if adapter supports it
    if (
      credentials.refreshToken &&
      credentials.expiresAt &&
      credentials.expiresAt < Date.now() + 30_000 &&
      adapter.refreshCredentials
    ) {
      try {
        credentials = await adapter.refreshCredentials(
          credentials,
          { clientId: opts.oauthClientId, clientSecret: opts.oauthClientSecret },
          fetcher,
        );
        const reEncrypted = await encryptSecret(JSON.stringify(credentials), opts.encryptionKey);
        await opts.hooks?.onCredentialsRefreshed?.(account.id, reEncrypted);
      } catch (err) {
        lastError = new OryxError(
          `Credential refresh failed for account '${account.name}': ${err instanceof Error ? err.message : "unknown"}`,
          { status: 401, code: "UNAUTHENTICATED", retryable: true, upstreamCode: "UNAUTHENTICATED" },
        );
        await opts.hooks?.onAccountFailure(account.id, Date.now() + 300_000, lastError.message);
        continue;
      }
    }

    const normalizedRequest: CanonicalRequest = { ...opts.request, model: resolvedModel };
    const upstreamReq = adapter.buildRequest(normalizedRequest, account, credentials);

    let upstreamRes: Response;
    try {
      upstreamRes = await fetcher(upstreamReq.url, {
        method: upstreamReq.method,
        headers: upstreamReq.headers,
        body: upstreamReq.body,
        signal: opts.signal,
      });
    } catch (err) {
      if (opts.signal?.aborted) {
        throw new OryxError("Client aborted request", { status: 499, code: "CLIENT_ABORTED" });
      }
      const msg = err instanceof Error ? err.message : "Upstream network error";
      lastError = new OryxError(msg, {
        status: 502,
        code: "BAD_GATEWAY",
        retryable: true,
        upstreamCode: "BAD_GATEWAY",
      });
      await opts.hooks?.onAccountFailure(account.id, Date.now() + 15_000, msg);
      continue;
    }

    if (!upstreamRes.ok) {
      const cat = categorizeUpstreamStatus(upstreamRes.status);
      const errText = await upstreamRes.text().catch(() => "");
      lastError = new OryxError(
        `Upstream ${account.providerId} returned ${upstreamRes.status}: ${errText.slice(0, 300)}`,
        {
          status: upstreamRes.status,
          code: cat.code,
          retryable: cat.retryable,
          upstreamCode: cat.code,
        },
      );
      const cooldownUntil =
        cat.cooldownSeconds > 0 ? Date.now() + cat.cooldownSeconds * 1000 : null;
      if (cat.rotateAccount) {
        await opts.hooks?.onAccountFailure(account.id, cooldownUntil, lastError.message);
      }
      if (!cat.retryable) {
        throw lastError;
      }
      continue;
    }

    await opts.hooks?.onAccountSuccess(account.id);

    if (opts.request.stream) {
      if (!upstreamRes.body) {
        throw new OryxError("Upstream returned empty stream body", {
          status: 502,
          code: "BAD_GATEWAY",
        });
      }
      return {
        stream: true,
        providerId: account.providerId,
        accountId: account.id,
        resolvedModel,
        eventStream: adapter.parseStream(upstreamRes.body, resolvedModel),
        attempts,
      };
    }

    const json = (await upstreamRes.json()) as Record<string, unknown>;
    const canonical = adapter.parseResponse(json, resolvedModel);
    return {
      stream: false,
      providerId: account.providerId,
      accountId: account.id,
      resolvedModel,
      response: canonical,
      attempts,
    };
  }

  throw (
    lastError ??
    new OryxError("All routing attempts exhausted", { status: 503, code: "ROUTING_EXHAUSTED" })
  );
}
