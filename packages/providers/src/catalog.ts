import type { ProviderMetadata } from "@oryx/shared";

export const PROVIDER_CATALOG: ProviderMetadata[] = [
  {
    id: "antigravity",
    name: "Google Antigravity",
    connectionType: "oauth",
    authTypes: ["oauth2", "api_key"],
    defaultBaseUrl: "https://daily-cloudcode-pa.googleapis.com",
    apiFormat: "gemini",
    implemented: true,
    description: "Google Antigravity OAuth pool with model aliases and request normalization",
  },
];
