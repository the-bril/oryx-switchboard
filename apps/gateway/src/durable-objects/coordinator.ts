import type { GatewayBindings } from "../env.js";

interface StickyState {
  accountId: string | null;
  count: number;
}

export class AccountCoordinator {
  private readonly state: DurableObjectState;
  private cursors = new Map<string, number>();
  private sticky = new Map<string, StickyState>();
  private rateBuckets = new Map<string, number[]>();

  constructor(state: DurableObjectState, _env: GatewayBindings) {
    this.state = state;
  }

  private async getCursor(key: string): Promise<number> {
    const cached = this.cursors.get(key);
    if (cached !== undefined) return cached;
    const stored = (await this.state.storage.get<number>(`cursor:${key}`)) ?? 0;
    this.cursors.set(key, stored);
    return stored;
  }

  private async setCursor(key: string, value: number): Promise<void> {
    this.cursors.set(key, value);
    await this.state.storage.put(`cursor:${key}`, value);
  }

  private async getSticky(key: string): Promise<StickyState> {
    const cached = this.sticky.get(key);
    if (cached) return cached;
    const stored = (await this.state.storage.get<StickyState>(`sticky:${key}`)) ?? {
      accountId: null,
      count: 0,
    };
    this.sticky.set(key, stored);
    return stored;
  }

  private async setSticky(key: string, value: StickyState): Promise<void> {
    this.sticky.set(key, value);
    await this.state.storage.put(`sticky:${key}`, value);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/cursor" && request.method === "POST") {
      const { key } = (await request.json()) as { key: string };
      const current = await this.getCursor(key);
      await this.setCursor(key, current + 1);
      return Response.json({ cursor: current });
    }

    if (url.pathname === "/round-robin/pick" && request.method === "POST") {
      const { key, stickyLimit = 1 } = (await request.json()) as {
        key: string;
        stickyLimit?: number;
      };
      const cursor = await this.getCursor(key);
      const sticky = await this.getSticky(key);

      if (stickyLimit > 1 && sticky.accountId && sticky.count < stickyLimit) {
        return Response.json({
          cursor,
          stickyAccountId: sticky.accountId,
          consecutiveCount: sticky.count,
        });
      }

      await this.setCursor(key, cursor + 1);
      if (sticky.accountId || sticky.count > 0) {
        await this.setSticky(key, { accountId: null, count: 0 });
      }
      return Response.json({ cursor, stickyAccountId: null, consecutiveCount: 0 });
    }

    if (url.pathname === "/round-robin/commit" && request.method === "POST") {
      const {
        key,
        accountId,
        stickyLimit = 1,
        attempts = 1,
      } = (await request.json()) as {
        key: string;
        accountId: string;
        stickyLimit?: number;
        attempts?: number;
      };

      if (attempts > 1) {
        const cursor = await this.getCursor(key);
        await this.setCursor(key, cursor + (attempts - 1));
      }

      if (stickyLimit > 1) {
        const prev = await this.getSticky(key);
        const nextCount = prev.accountId === accountId ? prev.count + 1 : 1;
        if (nextCount >= stickyLimit) {
          await this.setSticky(key, { accountId: null, count: 0 });
        } else {
          await this.setSticky(key, { accountId, count: nextCount });
        }
      } else {
        const prev = await this.getSticky(key);
        if (prev.accountId || prev.count > 0) {
          await this.setSticky(key, { accountId: null, count: 0 });
        }
      }

      return Response.json({ ok: true });
    }

    if (url.pathname === "/round-robin/status" && request.method === "GET") {
      const key = url.searchParams.get("key") ?? "antigravity";
      const cursor = await this.getCursor(key);
      const sticky = await this.getSticky(key);
      return Response.json({
        cursor,
        stickyAccountId: sticky.accountId,
        consecutiveCount: sticky.count,
      });
    }

    if (url.pathname === "/round-robin/reset" && request.method === "POST") {
      const { key = "antigravity" } = (await request.json().catch(() => ({}))) as {
        key?: string;
      };
      await this.setCursor(key, 0);
      await this.setSticky(key, { accountId: null, count: 0 });
      return Response.json({ ok: true, cursor: 0 });
    }

    if (url.pathname === "/ratelimit" && request.method === "POST") {
      const { key, limitRpm } = (await request.json()) as { key: string; limitRpm: number };
      const now = Date.now();
      const windowStart = now - 60_000;
      const timestamps = (this.rateBuckets.get(key) ?? []).filter((t) => t > windowStart);
      if (timestamps.length >= limitRpm) {
        this.rateBuckets.set(key, timestamps);
        return Response.json({ allowed: false, remaining: 0 }, { status: 429 });
      }
      timestamps.push(now);
      this.rateBuckets.set(key, timestamps);
      return Response.json({ allowed: true, remaining: Math.max(0, limitRpm - timestamps.length) });
    }

    return new Response("Not found", { status: 404 });
  }
}
