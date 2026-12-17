export interface UsageQueueMessage {
  id: string;
  apiKeyId: string | null;
  providerId: string;
  accountId: string | null;
  model: string;
  requestedModel: string;
  apiFormat: "openai" | "anthropic" | "gemini";
  routingStrategy: string;
  statusCode: number;
  errorType: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  reasoningTokens: number;
  estimatedCostUsd: number;
  durationMs: number;
  ttftMs: number | null;
  createdAt: number;
}

export interface GatewayBindings {
  DB: D1Database;
  CONFIG_KV?: KVNamespace;
  ARTIFACTS_R2?: R2Bucket;
  COORDINATOR?: DurableObjectNamespace;
  USAGE_QUEUE?: Queue<UsageQueueMessage>;
  ENCRYPTION_KEY: string;
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT?: string;
  ALLOW_PRIVATE_UPSTREAM?: string;
  ANTIGRAVITY_OAUTH_CLIENT_ID?: string;
  ANTIGRAVITY_OAUTH_CLIENT_SECRET?: string;
  ASSETS?: Fetcher;
}
