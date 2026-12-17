import type {
  CanonicalRequest,
  CanonicalResponse,
  CanonicalStreamEvent,
  DecryptedCredential,
  ModelDefinition,
  ProviderId,
  ProviderMetadata,
} from "@oryx/shared";

export interface ProviderAccountContext {
  id: string;
  providerId: ProviderId;
  name: string;
  authType: string;
  baseUrl: string | null;
  customHeaders?: Record<string, string>;
}

export interface BuiltUpstreamRequest {
  url: string;
  method: "POST" | "GET";
  headers: Record<string, string>;
  body?: string;
}

export interface OAuthRefreshConfig {
  clientId?: string;
  clientSecret?: string;
}

export interface ProviderConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  statusCode?: number;
  message: string;
  discoveredModels?: string[];
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly metadata: ProviderMetadata;
  getDefaultModels(): ModelDefinition[];
  resolveModelId?(requestedModel: string): string;
  buildRequest(
    request: CanonicalRequest,
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
  ): BuiltUpstreamRequest;
  parseResponse(body: Record<string, unknown>, model: string): CanonicalResponse;
  parseStream(stream: ReadableStream<Uint8Array>, model: string): ReadableStream<CanonicalStreamEvent>;
  testConnection(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<ProviderConnectionTestResult>;
  fetchModels?(
    account: ProviderAccountContext,
    credentials: DecryptedCredential,
    fetcher: typeof fetch,
  ): Promise<ModelDefinition[]>;
  refreshCredentials?(
    credentials: DecryptedCredential,
    config: OAuthRefreshConfig,
    fetcher: typeof fetch,
  ): Promise<DecryptedCredential>;
}
