import { describe, expect, it } from "vitest";
import { checkApiKeyPolicy, generateApiKey, hashPassword, verifyPassword } from "./index.js";

describe("@oryx/auth", () => {
  it("hashes and verifies passwords with PBKDF2-SHA256", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(hash.startsWith("pbkdf2_sha256:100000:")).toBe(true);
    expect(await verifyPassword("correct-horse-battery-staple", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
  });

  it("generates prefixed API keys and enforces permissions", async () => {
    const key = await generateApiKey();
    expect(key.plaintextKey.startsWith("oryx_sk_")).toBe(true);
    expect(key.keyHash).toHaveLength(64);

    const policy = {
      status: "active",
      allowedModels: ["gemini-4-hydrogen-sonar"],
      allowedProviders: ["antigravity"],
      expiresAt: null,
      usageLimitTokens: 1000,
      totalTokensUsed: 500,
    };

    expect(
      checkApiKeyPolicy(policy, { model: "gemini-4-hydrogen-sonar", providerId: "antigravity" }),
    ).toEqual({
      allowed: true,
    });
    expect(
      checkApiKeyPolicy(policy, { model: "claude-sonnet-4-5", providerId: "antigravity" }),
    ).toMatchObject({
      allowed: false,
      status: 403,
    });
  });
});
