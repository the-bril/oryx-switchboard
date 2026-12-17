import { describe, expect, it } from "vitest";
import {
  categorizeUpstreamStatus,
  decryptSecret,
  encryptSecret,
  isPrivateOrBlockedHostname,
  sha256Hex,
} from "./index.js";

describe("@oryx/shared crypto & security", () => {
  it("encrypts and decrypts secrets with AES-256-GCM", async () => {
    const master = "oryx-test-master-secret-key-32bytes!";
    const payload = JSON.stringify({ apiKey: "sk-test-1234567890" });
    const encrypted = await encryptSecret(payload, master);
    expect(encrypted).toMatch(/^v1:/);
    expect(encrypted).not.toContain("sk-test-1234567890");

    const decrypted = await decryptSecret(encrypted, master);
    expect(decrypted).toBe(payload);
  });

  it("fails decryption with wrong master key", async () => {
    const encrypted = await encryptSecret("secret", "master-key-one-123456");
    await expect(decryptSecret(encrypted, "master-key-two-123456")).rejects.toThrow();
  });

  it("hashes consistently with sha256Hex", async () => {
    const h1 = await sha256Hex("hello");
    const h2 = await sha256Hex("hello");
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);
  });

  it("blocks private/SSRF hostnames", () => {
    expect(isPrivateOrBlockedHostname("http://127.0.0.1:8080")).toBe(true);
    expect(isPrivateOrBlockedHostname("http://169.254.169.254/latest/meta-data")).toBe(true);
    expect(isPrivateOrBlockedHostname("http://10.0.0.5")).toBe(true);
    expect(isPrivateOrBlockedHostname("https://api.openai.com/v1")).toBe(false);
  });

  it("categorizes upstream HTTP errors accurately", () => {
    expect(categorizeUpstreamStatus(429)).toMatchObject({
      code: "RESOURCE_EXHAUSTED",
      retryable: true,
      rotateAccount: true,
    });
    expect(categorizeUpstreamStatus(400)).toMatchObject({
      code: "INVALID_ARGUMENT",
      retryable: false,
      rotateAccount: false,
    });
  });
});
