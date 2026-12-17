# ORYX ROUTER — Architecture & API Documentation

## 1. Deployment Split (Zero-VPS Core)

- **Frontend (`apps/web` → Vercel):** Next.js 15 App Router + React 19 + Tailwind CSS v4. Communicates directly with the Cloudflare Worker gateway via `NEXT_PUBLIC_GATEWAY_URL` using bearer admin session tokens.
- **Backend (`apps/gateway` → Cloudflare Workers):** Hono API gateway compiled cleanly to Cloudflare Workers (`workerd` / Web Standards).
  - **D1 (`DB`):** Persistent relational state via Drizzle ORM (`users`, `sessions`, `provider_accounts`, `models`, `combos`, `api_keys`, `wireguard_gateways`, `usage_logs`, `audit_logs`).
  - **Durable Objects (`COORDINATOR`):** `AccountCoordinator` maintains atomic round-robin cursors and sliding-window per-API-key RPM rate limiting.
  - **KV (`CONFIG_KV`):** Edge cache for hot configuration.
  - **R2 (`ARTIFACTS_R2`):** Daily JSON usage log snapshots written by Cron Triggers.
  - **Queues (`USAGE_QUEUE`):** Asynchronous usage log persistence (`max_batch_size: 25`), with `waitUntil` D1 fallback.
  - **Cron Triggers:** Runs `*/15 * * * *` to purge expired sessions, release elapsed account cooldowns, and archive snapshots to R2.

## 2. Platform Limitations & Realistic Alternatives

- **WireGuard on Cloudflare Workers:** Cloudflare Workers run in V8 isolates without raw UDP/tun kernel sockets, so WireGuard cannot execute inside a Worker.
  - *Alternative (Phase 5):* Optional `apps/wireguard-agent` running in Docker on a Linux VPS exposes an authenticated HTTPS forwarder bound to the `wg0` interface. Direct egress remains default.
- **PBKDF2 Iteration Cap in Workers:** Cloudflare Workers Web Crypto limits PBKDF2 to 100,000 iterations (`SHA-256`). `@oryx/auth` uses `100_000` iterations with 16-byte random salts and constant-time comparison.
- **Database Credentials Encryption:** All provider API keys and OAuth tokens are encrypted at rest with AES-256-GCM (`ENCRYPTION_KEY`) before hitting D1.

## 3. Implemented API Reference (Phase 1 & 2)

### Health
- `GET /health` — Verifies D1 connectivity and reports implemented provider count.

### Authentication (`/auth/*`)
- `GET /auth/status` — `{ initialized: boolean }`
- `POST /auth/setup` — Creates the initial admin user (only when 0 users exist) and returns session token.
- `POST /auth/login` — Authenticates email + password, returns session token.
- `POST /auth/logout` — Revokes current session token.
- `GET /auth/me` — Returns current authenticated admin.

### Admin Control Plane (`/admin/*`, Bearer session required)
- `GET /admin/overview` — Aggregated counts and recent 100-request metrics.
- `GET /admin/providers` — Full 21-provider catalog with implementation status and account counts.
- `GET /admin/accounts` / `POST /admin/accounts` / `PATCH /admin/accounts/:id` / `DELETE /admin/accounts/:id`
- `POST /admin/accounts/:id/test` — Executes live upstream connection probe and model discovery.
- `GET /admin/api-keys` / `POST /admin/api-keys` / `POST /admin/api-keys/:id/revoke` / `DELETE /admin/api-keys/:id`
- `GET /admin/models` — Catalog models with live availability status.
- `GET /admin/logs` — Recent metadata-only usage logs.

### Universal Gateway (`/v1/*`, Bearer `oryx_sk_*` or `x-api-key` required)
- `GET /v1/models` — OpenAI-compatible model list filtered by active accounts and API key policy.
- `POST /v1/chat/completions` — OpenAI Chat Completions (streaming SSE & non-streaming, tool calls, reasoning).
- `POST /v1/messages` — Anthropic Messages API (streaming SSE & non-streaming, thinking blocks, tool_use/tool_result).

## 4. Roadmap Status

- **Phase 1 (Foundation) & Phase 2 (Core Gateway):** Implemented, tested, and deployable.
- **Phase 3 (Full 21 Providers + OAuth UI flows):** Antigravity, Gemini, Anthropic, OpenAI, OpenRouter, DeepSeek, Qwen, Groq, Cerebras, Mistral, xAI, Together, Fireworks, Custom OpenAI, and Custom Anthropic adapters are implemented. Vertex AI, Codex OAuth, GitHub Copilot device-code, AWS Bedrock SigV4, Gemini CLI, and Cloudflare Workers AI binding are queued for Phase 3.
- **Phase 4–7:** Combos UI/routing, optional WireGuard agent (`apps/wireguard-agent`), Token Saver compression, and full Analytics charts.
