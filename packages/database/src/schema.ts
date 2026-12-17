import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("admin"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("users_email_idx").on(t.email)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: integer("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_idx").on(t.tokenHash),
    index("sessions_user_id_idx").on(t.userId),
  ],
);

export const providerAccounts = sqliteTable(
  "provider_accounts",
  {
    id: text("id").primaryKey(),
    providerId: text("provider_id").notNull(),
    name: text("name").notNull(),
    authType: text("auth_type").notNull().default("api_key"),
    baseUrl: text("base_url"),
    encryptedCredentials: text("encrypted_credentials").notNull(),
    status: text("status").notNull().default("active"),
    priority: integer("priority").notNull().default(100),
    weight: integer("weight").notNull().default(1),
    cooldownUntil: integer("cooldown_until"),
    totalRequests: integer("total_requests").notNull().default(0),
    failedRequests: integer("failed_requests").notNull().default(0),
    lastSuccessAt: integer("last_success_at"),
    lastErrorAt: integer("last_error_at"),
    lastErrorMessage: text("last_error_message"),
    customHeadersJson: text("custom_headers_json"),
    metadataJson: text("metadata_json"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("provider_accounts_provider_idx").on(t.providerId),
    index("provider_accounts_status_idx").on(t.status),
  ],
);

export const models = sqliteTable(
  "models",
  {
    id: text("id").primaryKey(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    displayName: text("display_name").notNull(),
    contextWindow: integer("context_window").notNull().default(128000),
    maxOutputTokens: integer("max_output_tokens").notNull().default(8192),
    capabilitiesJson: text("capabilities_json").notNull(),
    aliasesJson: text("aliases_json"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("models_provider_idx").on(t.providerId),
    uniqueIndex("models_provider_model_idx").on(t.providerId, t.modelId),
  ],
);

export const combos = sqliteTable(
  "combos",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    routingStrategy: text("routing_strategy").notNull().default("priority"),
    membersJson: text("members_json").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("combos_slug_idx").on(t.slug)],
);

export const apiKeys = sqliteTable(
  "api_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    status: text("status").notNull().default("active"),
    allowedModelsJson: text("allowed_models_json"),
    allowedProvidersJson: text("allowed_providers_json"),
    rateLimitRpm: integer("rate_limit_rpm"),
    usageLimitTokens: integer("usage_limit_tokens"),
    totalTokensUsed: integer("total_tokens_used").notNull().default(0),
    lastUsedAt: integer("last_used_at"),
    expiresAt: integer("expires_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("api_keys_hash_idx").on(t.keyHash),
    index("api_keys_user_idx").on(t.userId),
  ],
);

export const wireguardGateways = sqliteTable("wireguard_gateways", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  hostname: text("hostname").notNull(),
  endpoint: text("endpoint").notNull(),
  publicIp: text("public_ip"),
  region: text("region"),
  controlUrl: text("control_url").notNull(),
  encryptedToken: text("encrypted_token").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  priority: integer("priority").notNull().default(100),
  status: text("status").notNull().default("unknown"),
  latencyMs: integer("latency_ms"),
  lastHeartbeatAt: integer("last_heartbeat_at"),
  createdAt: integer("created_at").notNull(),
});

export const usageLogs = sqliteTable(
  "usage_logs",
  {
    id: text("id").primaryKey(),
    apiKeyId: text("api_key_id"),
    providerId: text("provider_id").notNull(),
    accountId: text("account_id"),
    model: text("model").notNull(),
    requestedModel: text("requested_model").notNull(),
    apiFormat: text("api_format").notNull(),
    routingStrategy: text("routing_strategy").notNull(),
    statusCode: integer("status_code").notNull(),
    errorType: text("error_type"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedTokens: integer("cached_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    estimatedCostUsd: real("estimated_cost_usd").notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    ttftMs: integer("ttft_ms"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("usage_logs_created_idx").on(t.createdAt),
    index("usage_logs_provider_idx").on(t.providerId),
    index("usage_logs_api_key_idx").on(t.apiKeyId),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    detailJson: text("detail_json"),
    ipAddress: text("ip_address"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("audit_logs_created_idx").on(t.createdAt)],
);
