import { randomTokenHex, sha256Hex } from "@oryx/shared";

export interface GeneratedApiKey {
  plaintextKey: string;
  keyPrefix: string;
  keyHash: string;
}

export async function generateApiKey(): Promise<GeneratedApiKey> {
  const secret = randomTokenHex(24);
  const plaintextKey = `oryx_sk_${secret}`;
  const keyPrefix = plaintextKey.slice(0, 16);
  const keyHash = await sha256Hex(plaintextKey);
  return { plaintextKey, keyPrefix, keyHash };
}

export async function hashApiKey(plaintextKey: string): Promise<string> {
  return sha256Hex(plaintextKey);
}

export async function generateSessionToken(): Promise<{ token: string; tokenHash: string }> {
  const token = randomTokenHex(32);
  const tokenHash = await sha256Hex(token);
  return { token, tokenHash };
}

export async function hashSessionToken(token: string): Promise<string> {
  return sha256Hex(token);
}

export interface ApiKeyPolicy {
  status: string;
  allowedModels: string[] | null;
  allowedProviders: string[] | null;
  expiresAt: number | null;
  usageLimitTokens: number | null;
  totalTokensUsed: number;
}

export function checkApiKeyPolicy(
  policy: ApiKeyPolicy,
  target: { model?: string; providerId?: string; now?: number },
): { allowed: true } | { allowed: false; reason: string; status: number } {
  const now = target.now ?? Date.now();
  if (policy.status !== "active") {
    return { allowed: false, reason: "API key is revoked or inactive", status: 401 };
  }
  if (policy.expiresAt && policy.expiresAt < now) {
    return { allowed: false, reason: "API key has expired", status: 401 };
  }
  if (policy.usageLimitTokens && policy.totalTokensUsed >= policy.usageLimitTokens) {
    return { allowed: false, reason: "API key token quota exceeded", status: 429 };
  }
  if (
    target.providerId &&
    policy.allowedProviders &&
    policy.allowedProviders.length > 0 &&
    !policy.allowedProviders.includes(target.providerId)
  ) {
    return {
      allowed: false,
      reason: `API key is not permitted to access provider '${target.providerId}'`,
      status: 403,
    };
  }
  if (
    target.model &&
    policy.allowedModels &&
    policy.allowedModels.length > 0 &&
    !policy.allowedModels.includes(target.model)
  ) {
    return {
      allowed: false,
      reason: `API key is not permitted to access model '${target.model}'`,
      status: 403,
    };
  }
  return { allowed: true };
}
