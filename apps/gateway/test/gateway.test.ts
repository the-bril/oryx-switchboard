import { describe, expect, it } from "vitest";
import type { GatewayBindings } from "../src/env.js";
import { createGatewayApp } from "../src/index.js";
import { createTestD1 } from "./d1-mock.js";

function createTestEnv(): GatewayBindings {
  return {
    DB: createTestD1(),
    ENCRYPTION_KEY: "oryx-integration-test-secret-32chars!",
    ENVIRONMENT: "test",
    ALLOW_PRIVATE_UPSTREAM: "true",
    ALLOWED_ORIGINS: "http://localhost:3000,https://oryx-router-web.vercel.app",
    ANTIGRAVITY_OAUTH_CLIENT_ID: "1071006060591-test.apps.googleusercontent.com",
    ANTIGRAVITY_OAUTH_CLIENT_SECRET: "test-oauth-secret",
  };
}

describe("ORYX Gateway End-to-End", () => {
  it("supports health check, admin setup, login, encrypted accounts, API keys, and cross-protocol routing + streaming", async () => {
    const env = createTestEnv();

    const mockUpstreamFetch: typeof fetch = async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("v1internal:retrieveUserQuotaSummary")) {
        return Response.json({
          groups: [
            {
              displayName: "Gemini",
              buckets: [
                { window: "5h", remainingFraction: 0.85, resetTime: "2026-12-16T18:00:00Z" },
                { window: "weekly", remainingFraction: 0.92, resetTime: "2026-12-20T00:00:00Z" },
              ],
            },
          ],
        });
      }
      if (urlStr.includes("v1internal:fetchAvailableModels")) {
        return Response.json({
          models: {
            "gemini-4-hydrogen-sonar": {
              displayName: "Antigravity Gemini 4 Hydrogen Sonar",
              quotaInfo: { remainingFraction: 0.9, resetTime: "2026-12-16T18:00:00Z" },
            },
            "gemini-2.5-pro": {
              displayName: "Antigravity Gemini 2.5 Pro",
              quotaInfo: { remainingFraction: 0.85, resetTime: "2026-12-16T18:00:00Z" },
            },
          },
        });
      }

      if (urlStr.includes("v1internal:streamGenerateContent")) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  response: {
                    candidates: [
                      {
                        content: { parts: [{ text: "Streamed from Antigravity!" }] },
                        finishReason: "STOP",
                      },
                    ],
                    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4 },
                  },
                })}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }

      if (urlStr.includes("v1internal:generateContent")) {
        const auth = (init?.headers as Record<string, string>)?.authorization;
        if (auth === "Bearer ag-token-1") {
          return new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 });
        }
        return Response.json({
          response: {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: "read_file",
                        args: { path: "README.md" },
                      },
                    },
                  ],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 7 },
          },
        });
      }

      if (urlStr.includes("oauth2.googleapis.com/token")) {
        return Response.json({
          access_token: "ya29.oauth-fresh-token",
          refresh_token: "1//oauth-fresh-refresh",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/cloud-platform",
        });
      }

      if (urlStr.includes("googleapis.com/oauth2/v1/userinfo")) {
        return Response.json({ email: "oauth-user@gmail.com" });
      }

      if (urlStr.includes("v1internal:loadCodeAssist")) {
        return Response.json({
          cloudaicompanionProject: { id: "real-ag-project-123" },
          currentTier: { name: "Standard" },
          allowedTiers: [{ id: "free-tier", isDefault: true }],
        });
      }

      if (urlStr.includes("v1internal:onboardUser")) {
        return Response.json({ done: true });
      }

      return new Response("Not found", { status: 404 });
    };

    const app = createGatewayApp({ fetcher: mockUpstreamFetch });

    // 1. Health check
    const healthRes = await app.request("/health", {}, env);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as { status: string; database: string };
    expect(healthJson).toMatchObject({ status: "ok", database: "connected" });

    // 2. Auth status -> setup -> login
    const statusRes = await app.request("/auth/status", {}, env);
    expect(await statusRes.json()).toEqual({ initialized: false });

    const setupRes = await app.request(
      "/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "ops@oryx.dev",
          name: "Operator",
          password: "super-secure-password",
        }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const setupJson = (await setupRes.json()) as { token: string };
    expect(setupJson.token).toBeTruthy();

    const adminHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${setupJson.token}`,
    };

    // 3. Add two Antigravity accounts (first will 429, second succeeds)
    const acc1Res = await app.request(
      "/admin/accounts",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          providerId: "antigravity",
          name: "Antigravity Primary",
          authType: "oauth2",
          accessToken: "ag-token-1",
          projectId: "proj-1",
          priority: 1,
        }),
      },
      env,
    );
    expect(acc1Res.status).toBe(201);

    const acc2Res = await app.request(
      "/admin/accounts",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          providerId: "antigravity",
          name: "Antigravity Backup",
          authType: "oauth2",
          accessToken: "ag-token-2",
          projectId: "proj-2",
          priority: 2,
        }),
      },
      env,
    );
    expect(acc2Res.status).toBe(201);

    // Ensure /admin/accounts never exposes plaintext credentials
    const listAccRes = await app.request("/admin/accounts", { headers: adminHeaders }, env);
    const listAccJson = (await listAccRes.json()) as { accounts: Array<{ id: string }> };
    const listAccText = JSON.stringify(listAccJson);
    expect(listAccText).not.toContain("ag-token-1");
    expect(listAccText).not.toContain("ag-token-2");

    // Verify /admin/accounts/:id/quota returns parsed summary & model quotas
    const firstAccId = listAccJson.accounts[0]?.id;
    expect(firstAccId).toBeTruthy();
    const quotaRes = await app.request(
      `/admin/accounts/${firstAccId}/quota`,
      { headers: adminHeaders },
      env,
    );
    expect(quotaRes.status).toBe(200);
    const quotaJson = (await quotaRes.json()) as {
      plan: string;
      quotas: Record<string, { remainingPercentage: number }>;
    };
    expect(quotaJson.plan).toBe("Standard");
    expect(quotaJson.quotas.gemini_session?.remainingPercentage).toBe(85);
    expect(quotaJson.quotas.gemini_weekly?.remainingPercentage).toBe(92);

    // 4. Create internal API key
    const keyRes = await app.request(
      "/admin/api-keys",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ name: "Claude Code Key" }),
      },
      env,
    );
    expect(keyRes.status).toBe(201);
    const keyJson = (await keyRes.json()) as { id: string; plaintextKey: string };
    expect(keyJson.plaintextKey.startsWith("oryx_sk_")).toBe(true);

    // 5. GET /v1/models
    const modelsRes = await app.request(
      "/v1/models",
      { headers: { authorization: `Bearer ${keyJson.plaintextKey}` } },
      env,
    );
    expect(modelsRes.status).toBe(200);
    const modelsJson = (await modelsRes.json()) as { data: { id: string }[] };
    expect(modelsJson.data.some((m) => m.id === "antigravity/gemini-4-hydrogen-sonar")).toBe(true);
    expect(modelsJson.data.some((m) => m.id === "antigravity/gemini-2.5-pro")).toBe(true);

    // 6. Anthropic Messages API -> Antigravity upstream with automatic failover & tool calling translation
    const msgRes = await app.request(
      "/v1/messages",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": keyJson.plaintextKey,
        },
        body: JSON.stringify({
          model: "antigravity/gemini-4-hydrogen-sonar",
          max_tokens: 512,
          messages: [{ role: "user", content: "Read README.md" }],
          tools: [
            {
              name: "read_file",
              input_schema: { type: "object", properties: { path: { type: "string" } } },
            },
          ],
        }),
      },
      env,
    );
    expect(msgRes.status).toBe(200);
    const msgJson = (await msgRes.json()) as {
      stop_reason: string;
      content: { type: string; name?: string }[];
    };
    expect(msgJson.stop_reason).toBe("tool_use");
    expect(msgJson.content[0]).toMatchObject({ type: "tool_use", name: "read_file" });

    // 7. OpenAI Chat Completions Streaming -> Antigravity upstream
    const streamRes = await app.request(
      "/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${keyJson.plaintextKey}`,
        },
        body: JSON.stringify({
          model: "antigravity/gemini-2.5-pro",
          stream: true,
          messages: [{ role: "user", content: "Hello" }],
        }),
      },
      env,
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    const sseBody = await streamRes.text();
    expect(sseBody).toContain("Streamed from Antigravity!");
    expect(sseBody).toContain("data: [DONE]");

    // 8. Verify usage logs & usage analytics endpoints
    const logsRes = await app.request("/admin/logs", { headers: adminHeaders }, env);
    const logsJson = (await logsRes.json()) as { logs: { providerId: string; statusCode: number }[] };
    expect(logsJson.logs.length).toBeGreaterThanOrEqual(2);

    const usageStatsRes = await app.request("/admin/usage/stats?period=all", { headers: adminHeaders }, env);
    expect(usageStatsRes.status).toBe(200);
    const usageStats = (await usageStatsRes.json()) as {
      totalRequests: number;
      totalPromptTokens: number;
      totalCompletionTokens: number;
      totalCost: number;
      byModel: Record<string, unknown>;
      byAccount: Record<string, unknown>;
      byApiKey: Record<string, unknown>;
      byEndpoint: Record<string, unknown>;
    };
    expect(usageStats.totalRequests).toBeGreaterThanOrEqual(2);
    expect(usageStats.totalPromptTokens).toBeGreaterThan(0);
    expect(usageStats.totalCost).toBeGreaterThan(0);
    expect(Object.keys(usageStats.byModel).length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(usageStats.byAccount).length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(usageStats.byApiKey).length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(usageStats.byEndpoint).length).toBeGreaterThanOrEqual(1);

    const usageDetailsRes = await app.request(
      "/admin/usage/details?page=1&pageSize=10",
      { headers: adminHeaders },
      env,
    );
    expect(usageDetailsRes.status).toBe(200);
    const usageDetails = (await usageDetailsRes.json()) as {
      details: { model: string; endpoint: string }[];
      pagination: { totalItems: number };
    };
    expect(usageDetails.pagination.totalItems).toBeGreaterThanOrEqual(2);

    // 9. Import 9Router backup batch (imports antigravity, skips non-antigravity, idempotent upsert)
    const importRes = await app.request(
      "/admin/accounts/import-9router",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          connections: [
            {
              id: "9r-ag-1",
              provider: "antigravity",
              authType: "oauth",
              name: "ag-user@example.com",
              email: "ag-user@example.com",
              accessToken: "ya29.imported-secret",
              refreshToken: "1//imported-refresh",
              expiresAt: "2026-12-01T11:44:10.786Z",
              projectId: "aicode-consumers",
              priority: 1,
              isActive: true,
              testStatus: "unavailable",
            },
            {
              id: "9r-kiro-1",
              provider: "kiro",
              authType: "oauth",
              name: "kiro-user@example.com",
              accessToken: "aoa-imported-kiro",
              refreshToken: "aor-imported-kiro",
              providerSpecificData: { profileArn: "arn:aws:codewhisperer:us-east-1:123:profile/ABC" },
              isActive: true,
            },
            {
              id: "9r-skip-1",
              provider: "unknown-provider",
              apiKey: "sk-x",
            },
          ],
        }),
      },
      env,
    );
    expect(importRes.status).toBe(200);
    expect(await importRes.json()).toMatchObject({ imported: 1, skipped: 2 });

    // Re-importing same IDs upserts instead of duplicating
    const reImportRes = await app.request(
      "/admin/accounts/import-9router",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          connections: [
            {
              id: "9r-ag-1",
              provider: "antigravity",
              authType: "oauth",
              name: "ag-user@example.com",
              accessToken: "ya29.imported-secret-v2",
              refreshToken: "1//imported-refresh",
              isActive: true,
            },
          ],
        }),
      },
      env,
    );
    expect(reImportRes.status).toBe(200);

    const searchAccRes = await app.request(
      "/admin/accounts?provider=antigravity&q=ag-user",
      { headers: adminHeaders },
      env,
    );
    const searchAccJson = (await searchAccRes.json()) as {
      accounts: { id: string; status: string }[];
      total: number;
    };
    expect(searchAccJson.total).toBe(1);
    expect(searchAccJson.accounts[0]).toMatchObject({ id: "9r-ag-1", status: "active" });
    expect(JSON.stringify(searchAccJson)).not.toContain("ya29.imported-secret");

    // 10. Antigravity Google OAuth popup flow (authorize + callback URL exchange)
    const authLocalRes = await app.request(
      "/admin/oauth/antigravity/authorize?origin=http://localhost:3000",
      { headers: adminHeaders },
      env,
    );
    expect(authLocalRes.status).toBe(200);
    const authLocalJson = (await authLocalRes.json()) as {
      authUrl: string;
      state: string;
      redirectUri: string;
      mode: string;
    };
    expect(authLocalJson.mode).toBe("popup");
    expect(authLocalJson.redirectUri).toBe("http://localhost:3000/callback");
    expect(authLocalJson.authUrl).toContain("accounts.google.com/o/oauth2/v2/auth");

    const authRemoteRes = await app.request(
      "/admin/oauth/antigravity/authorize?origin=https://oryx-router-web.vercel.app",
      { headers: adminHeaders },
      env,
    );
    expect(authRemoteRes.status).toBe(200);
    const authRemoteJson = (await authRemoteRes.json()) as {
      state: string;
      redirectUri: string;
      mode: string;
    };
    expect(authRemoteJson.mode).toBe("loopback_paste");
    expect(authRemoteJson.redirectUri).toBe("http://localhost:443/callback");

    const exchangeRes = await app.request(
      "/admin/oauth/antigravity/exchange",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          code: `http://localhost:443/callback?code=4/0A_MOCK_CODE&state=${encodeURIComponent(authRemoteJson.state)}`,
        }),
      },
      env,
    );
    expect(exchangeRes.status).toBe(201);
    const exchangeJson = (await exchangeRes.json()) as {
      ok: boolean;
      account: { name: string; email: string; projectId: string };
    };
    expect(exchangeJson.ok).toBe(true);
    expect(exchangeJson.account).toMatchObject({
      name: "oauth-user@gmail.com",
      email: "oauth-user@gmail.com",
      projectId: "real-ag-project-123",
    });
    expect(JSON.stringify(exchangeJson)).not.toContain("ya29.oauth-fresh-token");

    // 10b. Verify routing settings + auto round-robin rotation across healthy accounts
    const routingGetRes = await app.request("/admin/settings/routing", { headers: adminHeaders }, env);
    expect(routingGetRes.status).toBe(200);
    const routingGetJson = (await routingGetRes.json()) as {
      settings: { strategy: string; stickyRoundRobinLimit: number; maxRetries: number };
    };
    expect(routingGetJson.settings.strategy).toBe("round_robin");

    const routingPutRes = await app.request(
      "/admin/settings/routing",
      {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({ strategy: "round_robin", stickyRoundRobinLimit: 1, maxRetries: 8 }),
      },
      env,
    );
    expect(routingPutRes.status).toBe(200);

    const rrResetRes = await app.request(
      "/admin/settings/routing/reset",
      { method: "POST", headers: adminHeaders, body: JSON.stringify({ clearCooldowns: true }) },
      env,
    );
    expect(rrResetRes.status).toBe(200);

    const chat1 = await app.request(
      "/admin/playground/chat",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          model: "antigravity/gemini-2.5-pro",
          stream: true,
          messages: [{ role: "user", content: "One" }],
        }),
      },
      env,
    );
    expect(chat1.status).toBe(200);
    const acc1Used = chat1.headers.get("x-oryx-account");
    expect(chat1.headers.get("x-oryx-strategy")).toBe("round_robin");

    const chat2 = await app.request(
      "/admin/playground/chat",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          model: "antigravity/gemini-2.5-pro",
          stream: true,
          messages: [{ role: "user", content: "Two" }],
        }),
      },
      env,
    );
    expect(chat2.status).toBe(200);
    const acc2Used = chat2.headers.get("x-oryx-account");
    expect(acc1Used).toBeTruthy();
    expect(acc2Used).toBeTruthy();
    expect(acc2Used).not.toBe(acc1Used);

    // 10c. Combos CRUD + virtual combo slug routing + translator preview + API key update
    const comboCreateRes = await app.request(
      "/admin/combos",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          name: "Coding Auto",
          slug: "coding-auto",
          routingStrategy: "fallback",
          members: [
            { model: "antigravity/gemini-4-hydrogen-sonar", weight: 1 },
            { model: "antigravity/gemini-2.5-pro", weight: 1 },
          ],
          enabled: true,
        }),
      },
      env,
    );
    expect(comboCreateRes.status).toBe(201);
    const comboCreated = (await comboCreateRes.json()) as { combo: { id: string; slug: string } };
    expect(comboCreated.combo.slug).toBe("coding-auto");

    const comboChatRes = await app.request(
      "/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${keyJson.plaintextKey}`,
        },
        body: JSON.stringify({
          model: "coding-auto",
          stream: false,
          messages: [{ role: "user", content: "Ping combo" }],
        }),
      },
      env,
    );
    expect(comboChatRes.status).toBe(200);
    expect(comboChatRes.headers.get("x-oryx-strategy")).toBe("combo:fallback");

    const translatorRes = await app.request(
      "/admin/translator/preview",
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          sourceFormat: "anthropic",
          targetFormat: "gemini",
          targetModel: "antigravity/gemini-2.5-pro",
          body: {
            model: "claude-sonnet-4-5",
            max_tokens: 256,
            messages: [{ role: "user", content: "Translate me" }],
          },
        }),
      },
      env,
    );
    expect(translatorRes.status).toBe(200);
    const translatorJson = (await translatorRes.json()) as {
      resolvedModel: string;
      targetPayload: { model: string; request: { contents: unknown[] } };
    };
    expect(translatorJson.resolvedModel).toBe("gemini-2.5-pro");
    expect(translatorJson.targetPayload.model).toBe("gemini-2.5-pro");

    const patchKeyRes = await app.request(
      `/admin/api-keys/${keyJson.id}`,
      {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ name: "Claude Code Key Updated", rateLimitRpm: 120 }),
      },
      env,
    );
    expect(patchKeyRes.status).toBe(200);

    // 11. Revoke API key and verify 401
    await app.request(
      `/admin/api-keys/${keyJson.id}/revoke`,
      { method: "POST", headers: adminHeaders },
      env,
    );
    const revokedRes = await app.request(
      "/v1/models",
      { headers: { authorization: `Bearer ${keyJson.plaintextKey}` } },
      env,
    );
    expect(revokedRes.status).toBe(401);
  });
});
