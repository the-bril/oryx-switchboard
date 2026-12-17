import { describe, expect, it } from "vitest";
import { antigravityAdapter, PROVIDER_CATALOG } from "./index.js";

describe("@oryx/providers antigravity adapter", () => {
  it("exposes Antigravity catalog metadata", () => {
    expect(PROVIDER_CATALOG).toHaveLength(1);
    expect(PROVIDER_CATALOG[0]?.id).toBe("antigravity");
    expect(antigravityAdapter.id).toBe("antigravity");
  });

  it("builds Antigravity envelope requests and refreshes OAuth tokens", async () => {
    const antigravity = antigravityAdapter;

    const built = antigravity.buildRequest(
      {
        model: "antigravity/claude-opus-4-5",
        messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
        stream: true,
        sourceFormat: "openai",
      },
      {
        id: "acc_1",
        providerId: "antigravity",
        name: "AG 1",
        authType: "oauth2",
        baseUrl: null,
      },
      { accessToken: "ya29.token", projectId: "proj-1" },
    );

    expect(built.url).toContain("v1internal:streamGenerateContent");
    expect(built.headers.authorization).toBe("Bearer ya29.token");
    expect(built.headers["user-agent"]).toBe("antigravity/hub/2.33.0 darwin/arm64");
    expect(antigravity.resolveModelId("antigravity/gemini-4-hydrogen")).toBe("gemini-4-hydrogen-high");
    const body = JSON.parse(built.body ?? "{}") as { model: string; project: string };
    expect(body.model).toBe("claude-opus-4-5-thinking");
    expect(body.project).toBe("proj-1");

    const refreshed = await antigravity.refreshCredentials!(
      { refreshToken: "1//refresh" },
      { clientId: "cid", clientSecret: "csec" },
      async () =>
        Response.json({
          access_token: "ya29.new",
          expires_in: 3600,
        }),
    );
    expect(refreshed.accessToken).toBe("ya29.new");
    expect(refreshed.expiresAt).toBeGreaterThan(Date.now());
  });

  it("fetches and maps live Antigravity models via mock fetch", async () => {
    const antigravity = antigravityAdapter;
    const mockFetch: typeof fetch = async () =>
      Response.json({
        models: {
          "gemini-4-hydrogen-sonar": { displayName: "Gemini 4 Hydrogen Sonar", maxTokens: 1048576 },
          "gemini-2.5-pro": {},
        },
      });

    const result = await antigravity.testConnection(
      { id: "acc_2", providerId: "antigravity", name: "AG 2", authType: "oauth2", baseUrl: null },
      { accessToken: "ya29.test", projectId: "proj-test" },
      mockFetch,
    );
    expect(result.ok).toBe(true);
    expect(result.discoveredModels).toEqual(["gemini-4-hydrogen-sonar", "gemini-2.5-pro"]);

    const models = await antigravity.fetchModels!(
      { id: "acc_2", providerId: "antigravity", name: "AG 2", authType: "oauth2", baseUrl: null },
      { accessToken: "ya29.test", projectId: "proj-test" },
      mockFetch,
    );
    expect(models.map((m) => m.id)).toEqual(["gemini-4-hydrogen-sonar", "gemini-2.5-pro"]);
    expect(models[0]?.displayName).toBe("Gemini 4 Hydrogen Sonar");
  });
});
