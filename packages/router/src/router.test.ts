import { encryptSecret } from "@oryx/shared";
import { describe, expect, it } from "vitest";
import { executeGatewayRequest, orderAccounts, type RoutableAccount } from "./index.js";

const SECRET = "test-master-key-1234567890";

async function makeAccount(
  id: string,
  providerId: RoutableAccount["providerId"],
  overrides: Partial<RoutableAccount> = {},
): Promise<RoutableAccount> {
  return {
    id,
    providerId,
    name: `Acc ${id}`,
    authType: "api_key",
    baseUrl: null,
    status: "active",
    priority: 100,
    weight: 1,
    cooldownUntil: null,
    totalRequests: 0,
    failedRequests: 0,
    encryptedCredentials: await encryptSecret(
      JSON.stringify({ apiKey: `key-${id}` }),
      SECRET,
    ),
    ...overrides,
  };
}

describe("@oryx/router selection & failover", () => {
  it("skips disabled and cooldown accounts and orders by round-robin", async () => {
    const accounts = [
      await makeAccount("a", "antigravity", { priority: 1 }),
      await makeAccount("b", "antigravity", { priority: 2, cooldownUntil: Date.now() + 60_000 }),
      await makeAccount("c", "antigravity", { priority: 3 }),
    ];

    const ordered = orderAccounts(accounts, { strategy: "round_robin", roundRobinCursor: 1 });
    expect(ordered.map((a) => a.id)).toEqual(["c", "a"]);
  });

  it("fails over on 429 rate limit to second account and records cooldown", async () => {
    const accounts = [
      await makeAccount("acc1", "antigravity", { priority: 1 }),
      await makeAccount("acc2", "antigravity", { priority: 2 }),
    ];
    const failures: string[] = [];
    const successes: string[] = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      const auth = (init?.headers as Record<string, string>)?.authorization;
      if (auth === "Bearer key-acc1") {
        return new Response(JSON.stringify({ error: "rate limited" }), { status: 429 });
      }
      return Response.json({
        response: {
          candidates: [
            {
              content: { parts: [{ text: "failover ok" }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 },
        },
      });
    };

    const res = await executeGatewayRequest({
      accounts,
      encryptionKey: SECRET,
      strategy: "priority",
      fetcher: mockFetch,
      request: {
        model: "antigravity/gemini-2.5-pro",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        stream: false,
        sourceFormat: "openai",
      },
      hooks: {
        async onAccountSuccess(id) {
          successes.push(id);
        },
        async onAccountFailure(id) {
          failures.push(id);
        },
      },
    });

    expect(res.stream).toBe(false);
    if (!res.stream) {
      expect(res.accountId).toBe("acc2");
      expect(res.attempts).toBe(2);
      expect(res.response.content[0]).toEqual({ type: "text", text: "failover ok" });
    }
    expect(failures).toEqual(["acc1"]);
    expect(successes).toEqual(["acc2"]);
  });

  it("does not retry permanent 400 INVALID_ARGUMENT errors", async () => {
    const accounts = [
      await makeAccount("acc1", "antigravity", { priority: 1 }),
      await makeAccount("acc2", "antigravity", { priority: 2 }),
    ];
    let calls = 0;

    const mockFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    };

    await expect(
      executeGatewayRequest({
        accounts,
        encryptionKey: SECRET,
        fetcher: mockFetch,
        request: {
          model: "antigravity/gemini-2.5-pro",
          messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
          stream: false,
          sourceFormat: "openai",
        },
      }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_ARGUMENT" });
    expect(calls).toBe(1);
  });

  it("rotates round-robin least-recently-used accounts first and honors sticky pin", async () => {
    const accounts = [
      await makeAccount("a", "antigravity", { priority: 1, lastUsedAt: 3000 }),
      await makeAccount("b", "antigravity", { priority: 2, lastUsedAt: 1000 }),
      await makeAccount("c", "antigravity", { priority: 3, lastUsedAt: null }),
      await makeAccount("d", "antigravity", { priority: 4, lastUsedAt: null }),
    ];

    // Unused accounts ("c", "d") come first, rotated by cursor 1 => ["d", "c", "b", "a"]
    const rotated = orderAccounts(accounts, { strategy: "round_robin", roundRobinCursor: 1 });
    expect(rotated.map((a) => a.id)).toEqual(["d", "c", "b", "a"]);

    // Sticky pin places "a" first while keeping remaining accounts in round-robin order
    const sticky = orderAccounts(accounts, {
      strategy: "round_robin",
      roundRobinCursor: 0,
      stickyAccountId: "a",
    });
    expect(sticky.map((a) => a.id)).toEqual(["a", "c", "d", "b"]);
  });
});
