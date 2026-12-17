import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "@oryx/auth";
import { eq, sessions, users } from "@oryx/database";
import { changePasswordSchema, loginSchema, setupAdminSchema } from "@oryx/shared";
import { Hono } from "hono";
import type { GatewayBindings } from "../env.js";
import { requireAdminSession, type AppVariables } from "../middleware/auth.js";
import { getDb, getUserCount, recordAuditLog } from "../services/gateway-store.js";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createAuthRoutes() {
  const app = new Hono<{ Bindings: GatewayBindings; Variables: AppVariables }>();

  app.get("/status", async (c) => {
    const db = getDb(c.env);
    const count = await getUserCount(db);
    return c.json({ initialized: count > 0 });
  });

  app.post("/setup", async (c) => {
    const db = getDb(c.env);
    const existing = await getUserCount(db);
    if (existing > 0) {
      return c.json({ error: { message: "Admin account already initialized" } }, 409);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = setupAdminSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid input", issues: parsed.error.issues } }, 400);
    }

    const now = Date.now();
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(parsed.data.password);

    await db.insert(users).values({
      id: userId,
      email: parsed.data.email.toLowerCase(),
      name: parsed.data.name,
      passwordHash,
      role: "admin",
      createdAt: now,
      updatedAt: now,
    });

    const { token, tokenHash } = await generateSessionToken();
    await db.insert(sessions).values({
      id: crypto.randomUUID(),
      userId,
      tokenHash,
      expiresAt: now + SESSION_TTL_MS,
      ipAddress: c.req.header("cf-connecting-ip") ?? null,
      userAgent: c.req.header("user-agent") ?? null,
      createdAt: now,
    });

    await recordAuditLog(db, {
      userId,
      action: "admin.setup",
      targetType: "user",
      targetId: userId,
    });

    return c.json(
      {
        token,
        user: { id: userId, email: parsed.data.email.toLowerCase(), name: parsed.data.name, role: "admin" },
      },
      201,
    );
  });

  app.post("/login", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { message: "Invalid credentials payload" } }, 400);
    }

    const db = getDb(c.env);
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, parsed.data.email.toLowerCase()))
      .limit(1);
    const user = rows[0];
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return c.json({ error: { message: "Invalid email or password" } }, 401);
    }

    const now = Date.now();
    const { token, tokenHash } = await generateSessionToken();
    await db.insert(sessions).values({
      id: crypto.randomUUID(),
      userId: user.id,
      tokenHash,
      expiresAt: now + SESSION_TTL_MS,
      ipAddress: c.req.header("cf-connecting-ip") ?? null,
      userAgent: c.req.header("user-agent") ?? null,
      createdAt: now,
    });

    await recordAuditLog(db, {
      userId: user.id,
      action: "admin.login",
      targetType: "session",
    });

    return c.json({
      token,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  });

  app.post("/logout", requireAdminSession, async (c) => {
    const auth = c.req.header("authorization");
    const raw = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
    if (raw) {
      const db = getDb(c.env);
      const tokenHash = await hashSessionToken(raw);
      await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    }
    return c.json({ ok: true });
  });

  app.get("/me", requireAdminSession, (c) => {
    return c.json({ user: c.get("admin") });
  });

  app.post("/change-password", requireAdminSession, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = changePasswordSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { message: "New password must be at least 8 characters", issues: parsed.error.issues } },
        400,
      );
    }

    const admin = c.get("admin");
    if (!admin) {
      return c.json({ error: { message: "Unauthorized" } }, 401);
    }
    const db = getDb(c.env);
    const rows = await db.select().from(users).where(eq(users.id, admin.userId)).limit(1);
    const user = rows[0];
    if (!user) {
      return c.json({ error: { message: "User not found" } }, 404);
    }

    const valid = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
    if (!valid) {
      return c.json({ error: { message: "Current password is incorrect" } }, 401);
    }

    const now = Date.now();
    const newHash = await hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({ passwordHash: newHash, updatedAt: now })
      .where(eq(users.id, user.id));

    await recordAuditLog(db, {
      userId: user.id,
      action: "admin.password_changed",
      targetType: "user",
      targetId: user.id,
    });

    return c.json({ ok: true });
  });

  return app;
}
