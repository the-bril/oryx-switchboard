# ORYX ROUTER

Self-hosted AI Gateway & Multi-Provider Router built for **Cloudflare Workers + D1** (backend) and **Vercel + Next.js** (dashboard), designed for Claude Code, Antigravity, OpenCode, Codex, Cursor, and Cline.

## Workspace Structure (Phase 1 & 2)

```text
oryx-router/
├── apps/
│   ├── web/            # Next.js 15 App Router dashboard (Vercel)
│   └── gateway/        # Cloudflare Workers API gateway (Hono + D1 + DO + KV + R2 + Queues)
├── packages/
│   ├── shared/         # Shared types, Zod schemas, AES-256-GCM crypto, SSRF & error helpers
│   ├── database/       # Drizzle ORM SQLite/D1 schema & SQL migrations
│   ├── auth/           # PBKDF2-SHA256 passwords, session tokens, hashed API keys & policies
│   ├── adapters/       # Bidirectional OpenAI <-> Canonical <-> Anthropic <-> Gemini translators + SSE
│   ├── providers/      # ProviderAdapter interface, 21-provider catalog, 15 active adapters (incl. Antigravity)
│   └── router/         # Multi-account selection, cooldowns, failover, OAuth refresh
└── docs/
    └── ARCHITECTURE.md
```

## Quick Start (Local Development)

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Configure local gateway secrets:
   ```bash
   cp apps/gateway/.dev.vars.example apps/gateway/.dev.vars
   cp apps/web/.env.example apps/web/.env.local
   ```
3. Apply Drizzle D1 migrations locally:
   ```bash
   pnpm db:migrate:local
   ```
4. Start both Gateway (`:8787`) and Dashboard (`:3000`):
   ```bash
   pnpm dev
   ```
5. Open `http://localhost:3000/login` to create the initial admin account.

## Verification

- Typecheck all 8 packages: `pnpm typecheck`
- Run unit + end-to-end gateway tests: `pnpm test`
- Build Next.js frontend: `pnpm --filter @oryx/web build`
- Validate Cloudflare Worker bundle: `pnpm --filter @oryx/gateway exec wrangler deploy --dry-run`

## Deployment

- **Cloudflare Gateway:** Create D1, KV, R2, and Queue resources in Cloudflare, update IDs in `apps/gateway/wrangler.jsonc`, set `ENCRYPTION_KEY` via `wrangler secret put ENCRYPTION_KEY`, run `pnpm --filter @oryx/gateway db:migrate:remote`, and deploy with `pnpm --filter @oryx/gateway deploy`.
- **Vercel Dashboard:** Connect the repo in Vercel with root directory `apps/web` and set `NEXT_PUBLIC_GATEWAY_URL` to your deployed Worker URL.
