export type ProviderId = "antigravity";

export type AuthType = "api_key" | "oauth2" | "aws_sigv4" | "service_account";

export type ConnectionType = "rest" | "oauth" | "cloud_sdk";

export type RoutingStrategy =
  | "round_robin"
  | "weighted_round_robin"
  | "least_used"
  | "random"
  | "priority"
  | "sticky";

export interface RoutingSettings {
  strategy: RoutingStrategy;
  stickyRoundRobinLimit: number;
  maxRetries: number;
}

export type ApiFormat = "openai" | "anthropic" | "gemini";

export type UpstreamErrorCode =
  | "INVALID_ARGUMENT"
  | "UNAUTHENTICATED"
  | "PERMISSION_DENIED"
  | "MODEL_NOT_FOUND"
  | "TIMEOUT"
  | "RESOURCE_EXHAUSTED"
  | "INTERNAL"
  | "BAD_GATEWAY"
  | "UNAVAILABLE"
  | "DEADLINE_EXCEEDED";

export type AccountStatus = "active" | "cooldown" | "disabled" | "error";

export interface ModelCapabilities {
  streaming: boolean;
  toolCalling: boolean;
  reasoning: boolean;
  vision: boolean;
  jsonMode: boolean;
}

export interface ModelDefinition {
  id: string;
  displayName: string;
  providerId: ProviderId;
  contextWindow: number;
  maxOutputTokens: number;
  inputModalities: ("text" | "image" | "audio")[];
  outputModalities: ("text" | "image" | "audio")[];
  capabilities: ModelCapabilities;
  aliases?: string[];
}

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  connectionType: ConnectionType;
  authTypes: AuthType[];
  defaultBaseUrl: string;
  apiFormat: ApiFormat;
  implemented: boolean;
  description: string;
}

export type CanonicalRole = "system" | "user" | "assistant" | "tool";

export type CanonicalContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "image_url"; url: string; mediaType?: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean };

export interface CanonicalMessage {
  role: CanonicalRole;
  content: CanonicalContentPart[];
  name?: string;
  toolCallId?: string;
}

export interface CanonicalTool {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}

export interface CanonicalRequest {
  model: string;
  messages: CanonicalMessage[];
  system?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  stream: boolean;
  tools?: CanonicalTool[];
  toolChoice?: "auto" | "none" | "required" | { type: "tool"; name: string };
  responseFormat?:
    | { type: "text" }
    | { type: "json_object" }
    | { type: "json_schema"; schema: Record<string, unknown>; name?: string };
  thinking?: {
    enabled: boolean;
    budgetTokens?: number;
  };
  sourceFormat: ApiFormat;
  metadata?: Record<string, unknown>;
}

export interface CanonicalUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

export interface CanonicalResponse {
  id: string;
  model: string;
  content: CanonicalContentPart[];
  stopReason: "stop" | "length" | "tool_use" | "content_filter" | "error";
  usage: CanonicalUsage;
}

export type CanonicalStreamEvent =
  | { type: "message_start"; id: string; model: string; inputTokens?: number }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_use_start"; index: number; id: string; name: string }
  | { type: "tool_use_delta"; index: number; partialJson: string }
  | {
      type: "message_delta";
      stopReason?: CanonicalResponse["stopReason"];
      usage?: Partial<CanonicalUsage>;
    }
  | { type: "message_stop" }
  | { type: "error"; error: string; code?: string };

export interface DecryptedCredential {
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  projectId?: string;
  extra?: Record<string, string>;
}
