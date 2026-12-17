import { isOriginAllowed, parseAllowedOrigins } from "@oryx/auth";
import { createLogger } from "@oryx/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { AccountCoordinator } from "./durable-objects/coordinator.js";
import type { GatewayBindings, UsageQueueMessage } from "./env.js";
import type { AppVariables } from "./middleware/auth.js";
import { createAdminRoutes } from "./routes/admin.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createV1Routes } from "./routes/v1.js";
import { getDb, persistUsageBatch, runScheduledMaintenance } from "./services/gateway-store.js";

export { AccountCoordinator };

const log = createLogger("oryx-gateway");

export interface GatewayAppOptions {
  fetcher?: typeof fetch;
}

export function createGatewayApp(options: GatewayAppOptions = {}) {
  const app = new Hono<{ Bindings: GatewayBindings; Variables: AppVariables }>();

  app.use(
    "*",
    cors({
      origin: (origin, c) => {
        const allowed = parseAllowedOrigins(c.env.ALLOWED_ORIGINS);
        return isOriginAllowed(origin || null, allowed) ? origin || "*" : "";
      },
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "x-api-key",
        "anthropic-version",
        "anthropic-beta",
      ],
      exposeHeaders: ["x-oryx-provider", "x-oryx-account", "x-oryx-strategy"],
      credentials: true,
      maxAge: 86400,
    }),
  );

  app.get("/health", async (c) => {
    let dbOk = false;
    try {
      await c.env.DB.prepare("SELECT 1").first();
      dbOk = true;
    } catch {
      dbOk = false;
    }
    return c.json(
      {
        status: dbOk ? "ok" : "degraded",
        service: "oryx-gateway",
        environment: c.env.ENVIRONMENT ?? "development",
        database: dbOk ? "connected" : "error",
        providersImplemented: 1,
        timestamp: new Date().toISOString(),
      },
      dbOk ? 200 : 503,
    );
  });

  app.route("/auth", createAuthRoutes());
  app.route("/admin", createAdminRoutes(options.fetcher));
  app.route("/v1", createV1Routes(options.fetcher));

  // Fallback to static assets (Next.js SPA frontend) when running with Cloudflare assets binding
  app.all("*", async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.notFound();
  });

  app.onError((err, c) => {
    log.error("Unhandled gateway error", { message: err.message });
    return c.json({ error: { message: "Internal gateway error", code: "INTERNAL_ERROR" } }, 500);
  });

  return app;
}

const defaultApp = createGatewayApp();

export default {
  fetch: defaultApp.fetch,
  async queue(batch: MessageBatch<UsageQueueMessage>, env: GatewayBindings): Promise<void> {
    const db = getDb(env);
    await persistUsageBatch(db, batch.messages.map((m) => m.body));
  },
  async scheduled(
    _controller: ScheduledController,
    env: GatewayBindings,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(runScheduledMaintenance(env));
  },
};
