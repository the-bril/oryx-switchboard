import { z } from "zod";

export const providerIdSchema = z.enum(["antigravity"]);

export const authTypeSchema = z.enum(["api_key", "oauth2", "aws_sigv4", "service_account"]);

export const setupAdminSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(100),
  password: z.string().min(8).max(128),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

export const createAccountSchema = z.object({
  providerId: providerIdSchema,
  name: z.string().min(1).max(100),
  authType: authTypeSchema.default("api_key"),
  baseUrl: z.string().url().optional().or(z.literal("")),
  priority: z.number().int().min(0).max(1000).default(100),
  weight: z.number().int().min(1).max(1000).default(1),
  apiKey: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
  projectId: z.string().optional(),
  customHeaders: z.record(z.string()).optional(),
  defaultModels: z.array(z.string()).optional(),
});

export const updateAccountSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  baseUrl: z.string().url().optional().or(z.literal("")),
  priority: z.number().int().min(0).max(1000).optional(),
  weight: z.number().int().min(1).max(1000).optional(),
  status: z.enum(["active", "cooldown", "disabled", "error"]).optional(),
  clearCooldown: z.boolean().optional(),
  apiKey: z.string().min(1).optional(),
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().min(1).max(100),
  allowedModels: z.array(z.string()).optional(),
  allowedProviders: z.array(providerIdSchema).optional(),
  rateLimitRpm: z.number().int().min(1).max(100000).optional(),
  usageLimitTokens: z.number().int().min(1).optional(),
  expiresAt: z.number().int().optional(),
});

export const updateApiKeySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  status: z.enum(["active", "revoked"]).optional(),
  allowedModels: z.array(z.string()).nullable().optional(),
  allowedProviders: z.array(providerIdSchema).nullable().optional(),
  rateLimitRpm: z.number().int().min(1).max(100000).nullable().optional(),
  usageLimitTokens: z.number().int().min(1).nullable().optional(),
  expiresAt: z.number().int().nullable().optional(),
});

export const comboRoutingStrategySchema = z.enum(["fallback", "round_robin", "priority"]);

export const comboMemberSchema = z.object({
  model: z.string().min(1).max(200),
  weight: z.number().int().min(1).max(100).default(1),
});

export const createComboSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-zA-Z0-9_.\-/]+$/, "Slug may only contain letters, numbers, _, ., -, /"),
  routingStrategy: comboRoutingStrategySchema.default("fallback"),
  members: z.array(comboMemberSchema).min(1).max(20),
  enabled: z.boolean().default(true),
});

export const updateComboSchema = createComboSchema.partial();

export const translatorPreviewSchema = z.object({
  sourceFormat: z.enum(["openai", "anthropic"]),
  targetFormat: z.enum(["openai", "anthropic", "gemini"]),
  body: z.record(z.unknown()),
  targetModel: z.string().min(1).max(200).optional(),
  projectId: z.string().max(100).optional(),
});

export const nineRouterConnectionSchema = z
  .object({
    id: z.string().optional(),
    provider: z.string().min(1),
    authType: z.string().optional(),
    name: z.string().optional().nullable(),
    email: z.string().optional().nullable(),
    apiKey: z.string().optional().nullable(),
    accessToken: z.string().optional().nullable(),
    refreshToken: z.string().optional().nullable(),
    expiresAt: z.union([z.string(), z.number()]).optional().nullable(),
    projectId: z.string().optional().nullable(),
    scope: z.string().optional().nullable(),
    baseUrl: z.string().optional().nullable(),
    priority: z.number().optional(),
    weight: z.number().optional(),
    isActive: z.boolean().optional(),
    testStatus: z.string().optional().nullable(),
    lastError: z.string().optional().nullable(),
    lastErrorAt: z.string().optional().nullable(),
    lastUsedAt: z.string().optional().nullable(),
    providerSpecificData: z.record(z.unknown()).optional().nullable(),
  })
  .passthrough();

export const import9RouterBatchSchema = z.object({
  connections: z.array(nineRouterConnectionSchema).min(1).max(150),
  preserveStatus: z.boolean().optional().default(true),
});

export const antigravityOAuthExchangeSchema = z.object({
  code: z.string().min(1),
  redirectUri: z.string().url().optional(),
  state: z.string().optional(),
  name: z.string().min(1).max(100).optional(),
  priority: z.number().int().min(0).max(1000).optional().default(100),
  weight: z.number().int().min(1).max(1000).optional().default(1),
});

export const routingStrategySchema = z.enum([
  "round_robin",
  "weighted_round_robin",
  "least_used",
  "priority",
  "random",
  "sticky",
]);

export const routingSettingsSchema = z.object({
  strategy: routingStrategySchema.default("round_robin"),
  stickyRoundRobinLimit: z.number().int().min(1).max(20).default(1),
  maxRetries: z.number().int().min(1).max(25).default(8),
});

export const openAIChatRequestSchema = z
  .object({
    model: z.string().min(1),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["system", "developer", "user", "assistant", "tool"]),
            content: z.union([z.string(), z.array(z.unknown()), z.null()]).optional(),
            name: z.string().optional(),
            tool_calls: z.array(z.unknown()).optional(),
            tool_call_id: z.string().optional(),
            reasoning_content: z.string().optional(),
          })
          .passthrough(),
      )
      .min(1),
    max_tokens: z.number().int().positive().optional(),
    max_completion_tokens: z.number().int().positive().optional(),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
    stream: z.boolean().optional().default(false),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
    tools: z.array(z.unknown()).optional(),
    tool_choice: z.unknown().optional(),
    response_format: z.unknown().optional(),
    reasoning_effort: z.enum(["low", "medium", "high"]).optional(),
  })
  .passthrough();

export const anthropicMessagesRequestSchema = z
  .object({
    model: z.string().min(1),
    max_tokens: z.number().int().positive(),
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.union([z.string(), z.array(z.unknown())]),
          })
          .passthrough(),
      )
      .min(1),
    system: z.union([z.string(), z.array(z.unknown())]).optional(),
    temperature: z.number().min(0).max(1).optional(),
    top_p: z.number().min(0).max(1).optional(),
    stop_sequences: z.array(z.string()).optional(),
    stream: z.boolean().optional().default(false),
    tools: z.array(z.unknown()).optional(),
    tool_choice: z.unknown().optional(),
    thinking: z
      .object({
        type: z.enum(["enabled", "disabled"]),
        budget_tokens: z.number().int().positive().optional(),
      })
      .optional(),
    metadata: z.record(z.unknown()).optional(),
  })
  .passthrough();
