import type { ProviderId, RoutingStrategy } from "@oryx/shared";

export interface RoutableAccount {
  id: string;
  providerId: ProviderId;
  name: string;
  authType: string;
  baseUrl: string | null;
  status: string;
  priority: number;
  weight: number;
  cooldownUntil: number | null;
  totalRequests: number;
  failedRequests: number;
  lastUsedAt?: number | null;
  encryptedCredentials: string;
  customHeaders?: Record<string, string>;
}

export interface SelectionContext {
  strategy: RoutingStrategy;
  roundRobinCursor?: number;
  stickyKey?: string;
  stickyAccountId?: string;
  excludeIds?: Set<string>;
  now?: number;
}

export function isAccountEligible(account: RoutableAccount, now: number): boolean {
  if (account.status === "disabled" || account.status === "error") return false;
  if (account.cooldownUntil && account.cooldownUntil > now) return false;
  return true;
}

export function orderAccounts(
  accounts: RoutableAccount[],
  ctx: SelectionContext,
): RoutableAccount[] {
  const now = ctx.now ?? Date.now();
  const eligible = accounts.filter(
    (a) => isAccountEligible(a, now) && !ctx.excludeIds?.has(a.id),
  );
  if (eligible.length <= 1) return eligible;

  if (ctx.strategy === "sticky" && ctx.stickyAccountId) {
    const pinned = eligible.find((a) => a.id === ctx.stickyAccountId);
    if (pinned) {
      return [pinned, ...eligible.filter((a) => a.id !== pinned.id)];
    }
  }

  if (ctx.strategy === "priority") {
    return [...eligible].sort(
      (a, b) =>
        a.priority - b.priority ||
        a.totalRequests - b.totalRequests ||
        a.id.localeCompare(b.id),
    );
  }

  if (ctx.strategy === "least_used") {
    return [...eligible].sort(
      (a, b) =>
        a.totalRequests - b.totalRequests ||
        a.priority - b.priority ||
        a.id.localeCompare(b.id),
    );
  }

  if (ctx.strategy === "random") {
    const copy = [...eligible];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  }

  if (ctx.strategy === "weighted_round_robin") {
    const base = [...eligible].sort(
      (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
    );
    const expanded: RoutableAccount[] = [];
    for (const acc of base) {
      const w = Math.max(1, Math.min(10, acc.weight));
      for (let i = 0; i < w; i++) expanded.push(acc);
    }
    const cursor = (ctx.roundRobinCursor ?? 0) % expanded.length;
    const first = expanded[cursor]!;
    return [first, ...base.filter((a) => a.id !== first.id)];
  }

  // round_robin default: LRU (never-used / oldest-used first) + cursor tie-breaker + optional sticky pin
  const stickyPin =
    ctx.stickyAccountId ? eligible.find((a) => a.id === ctx.stickyAccountId) : undefined;
  const pool = stickyPin ? eligible.filter((a) => a.id !== stickyPin.id) : eligible;

  const sorted = [...pool].sort(
    (a, b) =>
      (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) ||
      a.priority - b.priority ||
      a.id.localeCompare(b.id),
  );

  let rotated = sorted;
  if (sorted.length > 1) {
    const firstTs = sorted[0]!.lastUsedAt ?? 0;
    let tieCount = 0;
    while (tieCount < sorted.length && (sorted[tieCount]!.lastUsedAt ?? 0) === firstTs) {
      tieCount += 1;
    }
    if (tieCount > 1) {
      const start = (ctx.roundRobinCursor ?? 0) % tieCount;
      rotated = [
        ...sorted.slice(start, tieCount),
        ...sorted.slice(0, start),
        ...sorted.slice(tieCount),
      ];
    }
  }

  return stickyPin ? [stickyPin, ...rotated] : rotated;
}

export interface TargetResolution {
  providerId: ProviderId | null;
  modelId: string;
}

const KNOWN_PROVIDERS = new Set<string>(["antigravity"]);

export function parseModelTarget(requestedModel: string): TargetResolution {
  const slashIdx = requestedModel.indexOf("/");
  if (slashIdx > 0) {
    const prefix = requestedModel.slice(0, slashIdx);
    const rest = requestedModel.slice(slashIdx + 1);
    if (KNOWN_PROVIDERS.has(prefix) && rest.length > 0) {
      return { providerId: prefix as ProviderId, modelId: rest };
    }
  }
  return { providerId: null, modelId: requestedModel };
}
