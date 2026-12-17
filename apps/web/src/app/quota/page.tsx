"use client";

import { Switch } from "@headlessui/react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Hourglass,
  PowerOff,
  RefreshCw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { CardGridSkeleton, Skeleton } from "@/components/Skeleton";
import { gatewayFetch } from "@/lib/gateway";

interface AccountRow {
  id: string;
  providerId: string;
  name: string;
  authType: string;
  status: string;
  priority: number;
  cooldownUntil: number | null;
  totalRequests: number;
  failedRequests: number;
  lastErrorMessage: string | null;
}

interface RawQuotaEntry {
  displayName: string;
  used: number;
  total: number;
  remainingPercentage: number;
  resetAt: string | null;
}

interface QuotaRow {
  modelKey: string;
  name: string;
  used: number;
  total: number;
  remaining: number;
  resetAt: string | null;
}

interface AccountQuotaState {
  plan?: string;
  quotas: QuotaRow[];
  message?: string;
  fetchedAt?: number;
}

const CACHE_KEY = "oryx_quota_cache_v1";
const AUTO_REFRESH_KEY = "oryx_quota_autorefresh_v1";
const HIDDEN_QUOTAS_KEY = "oryx_quota_hidden_v1";

function normalizeAntigravityQuotas(rawQuotas: Record<string, RawQuotaEntry> | undefined): QuotaRow[] {
  if (!rawQuotas) return [];
  const entries = Object.entries(rawQuotas);
  const summaryKeys = new Set([
    "gemini_session",
    "gemini_weekly",
    "gemini_argon_session",
    "gemini_argon_weekly",
    "claude_gpt_session",
    "claude_gpt_weekly",
  ]);

  const out: QuotaRow[] = [];
  const pushSummary = (key: string) => {
    const q = rawQuotas[key];
    if (!q) return;
    out.push({
      modelKey: key,
      name: q.displayName || key,
      used: q.used ?? 0,
      total: q.total ?? 1000,
      remaining: Math.max(0, Math.round(q.remainingPercentage ?? 0)),
      resetAt: q.resetAt ?? null,
    });
  };

  const geminiModels = entries.filter(
    ([k]) => k.startsWith("gemini-") && !k.includes("image") && !k.includes("argon"),
  );
  const argonModels = entries.filter(([k]) => k.startsWith("gemini-") && k.includes("argon"));
  const claudeModels = entries.filter(([k]) => k.startsWith("claude-"));
  const imageModels = entries.filter(([k]) => k.includes("image"));
  const otherModels = entries.filter(
    ([k]) =>
      !k.startsWith("gemini-") &&
      !k.startsWith("claude-") &&
      !k.includes("image") &&
      !summaryKeys.has(k),
  );

  if (rawQuotas.gemini_session) pushSummary("gemini_session");
  else if (geminiModels.length > 0) {
    const min = geminiModels.reduce((a, b) =>
      (b[1].remainingPercentage ?? 100) < (a[1].remainingPercentage ?? 100) ? b : a,
    )[1];
    out.push({
      modelKey: "gemini",
      name: "Gemini (Flash / Pro)",
      used: min.used ?? 0,
      total: min.total ?? 1000,
      remaining: Math.max(0, Math.round(min.remainingPercentage ?? 0)),
      resetAt: min.resetAt ?? null,
    });
  }
  if (rawQuotas.gemini_weekly) pushSummary("gemini_weekly");

  if (rawQuotas.gemini_argon_session) pushSummary("gemini_argon_session");
  else if (!rawQuotas.gemini_argon_weekly && argonModels.length > 0) {
    const min = argonModels.reduce((a, b) =>
      (b[1].remainingPercentage ?? 100) < (a[1].remainingPercentage ?? 100) ? b : a,
    )[1];
    out.push({
      modelKey: "gemini_argon",
      name: "Gemini 4 Argon",
      used: min.used ?? 0,
      total: min.total ?? 1000,
      remaining: Math.max(0, Math.round(min.remainingPercentage ?? 0)),
      resetAt: min.resetAt ?? null,
    });
  }
  if (rawQuotas.gemini_argon_weekly) pushSummary("gemini_argon_weekly");

  if (rawQuotas.claude_gpt_session) pushSummary("claude_gpt_session");
  else if (claudeModels.length > 0) {
    const min = claudeModels.reduce((a, b) =>
      (b[1].remainingPercentage ?? 100) < (a[1].remainingPercentage ?? 100) ? b : a,
    )[1];
    out.push({
      modelKey: "claude",
      name: "Claude (Sonnet / Opus)",
      used: min.used ?? 0,
      total: min.total ?? 1000,
      remaining: Math.max(0, Math.round(min.remainingPercentage ?? 0)),
      resetAt: min.resetAt ?? null,
    });
  }
  if (rawQuotas.claude_gpt_weekly) pushSummary("claude_gpt_weekly");

  for (const [k, v] of imageModels) {
    out.push({
      modelKey: k,
      name: v.displayName || k,
      used: v.used ?? 0,
      total: v.total ?? 1000,
      remaining: Math.max(0, Math.round(v.remainingPercentage ?? 0)),
      resetAt: v.resetAt ?? null,
    });
  }

  if (!rawQuotas.claude_gpt_session && !rawQuotas.claude_gpt_weekly) {
    for (const [k, v] of otherModels) {
      out.push({
        modelKey: k,
        name: v.displayName || k,
        used: v.used ?? 0,
        total: v.total ?? 1000,
        remaining: Math.max(0, Math.round(v.remainingPercentage ?? 0)),
        resetAt: v.resetAt ?? null,
      });
    }
  }

  return out;
}

function formatCountdown(resetAt: string | null): string {
  if (!resetAt) return "—";
  const diff = new Date(resetAt).getTime() - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return "—";
  const mins = Math.ceil(diff / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return `in ${hrs}h ${remMins}m`;
  const days = Math.floor(hrs / 24);
  return `in ${days}d ${hrs % 24}h`;
}

function formatResetDate(resetAt: string | null): string {
  if (!resetAt) return "";
  const d = new Date(resetAt);
  if (!Number.isFinite(d.getTime())) return "";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const dayAfter = new Date(tomorrow.getTime() + 86_400_000);
  const dayLabel =
    d >= today && d < tomorrow
      ? "Today"
      : d >= tomorrow && d < dayAfter
        ? "Tomorrow"
        : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const timeLabel = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${dayLabel}, ${timeLabel}`;
}

function earliestResetMs(quotas: QuotaRow[] | undefined): number {
  if (!quotas?.length) return Infinity;
  return quotas.reduce((min, q) => {
    if (!q.resetAt) return min;
    const ms = new Date(q.resetAt).getTime();
    return Number.isFinite(ms) ? Math.min(min, ms) : min;
  }, Infinity);
}

function quotaAvailability(quotas: QuotaRow[] | undefined): "available" | "depleted" | "unknown" {
  if (!quotas?.length) return "unknown";
  return quotas.some((q) => q.remaining <= 5) ? "depleted" : "available";
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function QuotaTrackerPage() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [totalAccounts, setTotalAccounts] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expiringFirst, setExpiringFirst] = useState(false);

  const [quotaMap, setQuotaMap] = useState<Record<string, AccountQuotaState>>({});
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [errorMap, setErrorMap] = useState<Record<string, string | null>>({});
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([]);

  const [loadingPage, setLoadingPage] = useState(true);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [bulkToggling, setBulkToggling] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [countdown, setCountdown] = useState(60);
  const [feedback, setFeedback] = useState<string | null>(null);

  const cancelBatchRef = useRef(false);

  useEffect(() => {
    setQuotaMap(readLocalJson<Record<string, AccountQuotaState>>(CACHE_KEY, {}));
    setHiddenKeys(readLocalJson<string[]>(HIDDEN_QUOTAS_KEY, []));
    const savedAuto = readLocalJson<boolean>(AUTO_REFRESH_KEY, true);
    setAutoRefresh(savedAuto);
  }, []);

  const fetchAccountQuota = useCallback(async (accId: string, force = false) => {
    setLoadingMap((m) => ({ ...m, [accId]: true }));
    setErrorMap((m) => ({ ...m, [accId]: null }));
    try {
      const res = await gatewayFetch<{
        plan?: string;
        quotas?: Record<string, RawQuotaEntry>;
        message?: string;
        fetchedAt?: number;
      }>(`/admin/accounts/${accId}/quota${force ? "?force=1" : ""}`);

      const nextState: AccountQuotaState = {
        plan: res.plan,
        quotas: normalizeAntigravityQuotas(res.quotas),
        message: res.message,
        fetchedAt: res.fetchedAt ?? Date.now(),
      };

      setQuotaMap((prev) => {
        const next = { ...prev, [accId]: nextState };
        try {
          // Keep cache bounded to recent 200 entries
          const trimmed = Object.fromEntries(Object.entries(next).slice(-200));
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(trimmed));
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
    } catch (err) {
      setErrorMap((m) => ({
        ...m,
        [accId]: err instanceof Error ? err.message : "Failed to load quota",
      }));
    } finally {
      setLoadingMap((m) => ({ ...m, [accId]: false }));
    }
  }, []);

  const fetchAllOnPage = useCallback(
    async (list: AccountRow[], force = false) => {
      if (list.length === 0) return;
      cancelBatchRef.current = false;
      setRefreshingAll(true);
      const concurrency = 4;
      let cursor = 0;
      const worker = async () => {
        while (!cancelBatchRef.current) {
          const idx = cursor++;
          const acc = list[idx];
          if (!acc) return;
          if (!force && acc.status !== "active") continue;
          await fetchAccountQuota(acc.id, force);
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
      } finally {
        setRefreshingAll(false);
      }
    },
    [fetchAccountQuota],
  );

  const loadAccounts = useCallback(
    async (forceQuotas = false) => {
      setLoadingPage(true);
      setFeedback(null);
      try {
        const params = new URLSearchParams({
          provider: "antigravity",
          limit: String(pageSize),
          offset: String(page * pageSize),
        });
        if (statusFilter !== "all") params.set("status", statusFilter);
        if (searchQuery.trim()) params.set("q", searchQuery.trim());

        const res = await gatewayFetch<{ accounts: AccountRow[]; total?: number }>(
          `/admin/accounts?${params.toString()}`,
        );
        setAccounts(res.accounts);
        setTotalAccounts(res.total ?? res.accounts.length);
        setLoadingPage(false);
        void fetchAllOnPage(res.accounts, forceQuotas);
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : "Failed to load accounts");
        setLoadingPage(false);
      }
    },
    [page, pageSize, statusFilter, searchQuery, fetchAllOnPage],
  );

  useEffect(() => {
    void loadAccounts(false);
    return () => {
      cancelBatchRef.current = true;
    };
  }, [loadAccounts]);

  // Auto-refresh timer (60s) paused when tab is hidden
  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_REFRESH_KEY, JSON.stringify(autoRefresh));
    } catch {
      // Ignore
    }
    if (!autoRefresh) return;
    setCountdown(60);
    const tickId = setInterval(() => {
      if (document.hidden) return;
      setCountdown((c) => {
        if (c <= 1) {
          void fetchAllOnPage(accounts, true);
          return 60;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(tickId);
  }, [autoRefresh, accounts, fetchAllOnPage]);

  const sortedAccounts = useMemo(() => {
    if (!expiringFirst) return accounts;
    return [...accounts].sort((a, b) => {
      const ra = earliestResetMs(quotaMap[a.id]?.quotas);
      const rb = earliestResetMs(quotaMap[b.id]?.quotas);
      return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
    });
  }, [accounts, expiringFirst, quotaMap]);

  const depletedIds = useMemo(
    () =>
      sortedAccounts
        .filter((a) => a.status === "active" && quotaAvailability(quotaMap[a.id]?.quotas) === "depleted")
        .map((a) => a.id),
    [sortedAccounts, quotaMap],
  );

  const availableIds = useMemo(
    () =>
      sortedAccounts
        .filter((a) => a.status !== "active" && quotaAvailability(quotaMap[a.id]?.quotas) === "available")
        .map((a) => a.id),
    [sortedAccounts, quotaMap],
  );

  const toggleAccountStatus = async (id: string, nextActive: boolean) => {
    try {
      await gatewayFetch(`/admin/accounts/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextActive ? "active" : "disabled" }),
      });
      setAccounts((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: nextActive ? "active" : "disabled" } : a)),
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to update account status");
    }
  };

  const bulkSetStatus = async (ids: string[], nextActive: boolean) => {
    if (ids.length === 0 || bulkToggling) return;
    setBulkToggling(true);
    try {
      await Promise.all(
        ids.map((id) =>
          gatewayFetch(`/admin/accounts/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ status: nextActive ? "active" : "disabled" }),
          }),
        ),
      );
      setAccounts((prev) =>
        prev.map((a) => (ids.includes(a.id) ? { ...a, status: nextActive ? "active" : "disabled" } : a)),
      );
      setFeedback(
        `${nextActive ? "Enabled" : "Disabled"} ${ids.length} account(s) based on current quota.`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Bulk update failed");
    } finally {
      setBulkToggling(false);
    }
  };

  const toggleHiddenQuota = (modelKey: string) => {
    setHiddenKeys((prev) => {
      const next = prev.includes(modelKey) ? prev.filter((k) => k !== modelKey) : [...prev, modelKey];
      try {
        window.localStorage.setItem(HIDDEN_QUOTAS_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  const totalPages = Math.max(1, Math.ceil(totalAccounts / pageSize));
  const startIdx = totalAccounts > 0 ? page * pageSize + 1 : 0;
  const endIdx = Math.min((page + 1) * pageSize, totalAccounts);

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Quota Tracker</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Live 5h &amp; weekly Antigravity quota limits, reset countdowns, and auto-disable controls.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-[160px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search email..."
                className="h-9 pl-8 pr-3 text-xs rounded-full border border-[var(--border)] bg-[var(--surface)] w-full sm:w-56"
              />
            </div>

            <SelectMenu
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val as "all" | "active" | "disabled");
                setPage(0);
              }}
              options={[
                { value: "all", label: "All accounts" },
                { value: "active", label: "Active" },
                { value: "disabled", label: "Turned off" },
              ]}
              buttonClassName="h-9 px-3.5 text-xs font-medium rounded-full border border-[var(--border)] bg-[var(--surface)]"
            />

            <button
              type="button"
              onClick={() => setExpiringFirst((v) => !v)}
              className={`h-9 px-3 sm:px-3.5 rounded-full border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                expiringFirst
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300"
                  : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)]"
              }`}
              title="Sort current page by earliest quota reset time"
            >
              <Hourglass className="w-3.5 h-3.5" />
              <span>Expiring</span>
            </button>

            <button
              type="button"
              disabled={bulkToggling || depletedIds.length === 0}
              onClick={() => void bulkSetStatus(depletedIds, false)}
              className="h-9 px-3 sm:px-3.5 rounded-full border border-rose-500/30 bg-rose-500/5 text-[var(--status-err)] text-xs font-medium flex items-center gap-1.5 hover:bg-rose-500/15 disabled:opacity-40"
              title="Turn off active accounts with ≤5% remaining quota on this page"
            >
              <PowerOff className="w-3.5 h-3.5" />
              <span>Off Empty ({depletedIds.length})</span>
            </button>

            <button
              type="button"
              disabled={bulkToggling || availableIds.length === 0}
              onClick={() => void bulkSetStatus(availableIds, true)}
              className="h-9 px-3 sm:px-3.5 rounded-full border border-emerald-500/30 bg-emerald-500/5 text-[var(--status-ok)] text-xs font-medium flex items-center gap-1.5 hover:bg-emerald-500/15 disabled:opacity-40"
              title="Re-enable turned-off accounts with available quota on this page"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>On Ready ({availableIds.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className="h-9 px-3 sm:px-3.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--surface-elevated)]"
            >
              <span
                className={`h-2 w-2 rounded-full ${autoRefresh ? "bg-emerald-500" : "bg-[var(--text-muted)]"}`}
              />
              <span>Auto</span>
              {autoRefresh && <span className="font-mono text-[11px] text-[var(--text-muted)]">({countdown}s)</span>}
            </button>

            <button
              type="button"
              disabled={refreshingAll}
              onClick={() => void fetchAllOnPage(accounts, true)}
              className="h-9 px-3.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        {feedback && (
          <div className="p-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-xs flex items-center justify-between">
            <span>{feedback}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              Dismiss
            </button>
          </div>
        )}

        {loadingPage && accounts.length === 0 ? (
          <CardGridSkeleton count={4} height="h-56" />
        ) : sortedAccounts.length === 0 ? (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-12 text-center text-xs text-[var(--text-muted)]">
            No Antigravity accounts match the current filters.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {sortedAccounts.map((acc) => {
              const qState = quotaMap[acc.id];
              const isLoading = Boolean(loadingMap[acc.id]);
              const errMsg = errorMap[acc.id];
              const isActive = acc.status === "active";
              const allQuotas = qState?.quotas ?? [];
              const visibleQuotas = allQuotas.filter((q) => !hiddenKeys.includes(q.modelKey));
              const hiddenList = allQuotas.filter((q) => hiddenKeys.includes(q.modelKey));

              return (
                <div
                  key={acc.id}
                  className={`border border-[var(--border)] bg-[var(--surface)] rounded-3xl shadow-[var(--card-shadow)] overflow-hidden transition-opacity ${
                    !isActive ? "opacity-65" : ""
                  }`}
                >
                  <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2 bg-[var(--bg)]/45">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold truncate" title={acc.name}>
                          {acc.name}
                        </span>
                        {qState?.plan && qState.plan !== "Unknown" && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-mint)] text-[10px] font-semibold shrink-0">
                            {qState.plan}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-2 mt-0.5">
                        <span>{acc.totalRequests.toLocaleString()} req</span>
                        <span>·</span>
                        <span>{acc.failedRequests} err</span>
                        {acc.cooldownUntil && acc.cooldownUntil > Date.now() && (
                          <>
                            <span>·</span>
                            <span className="text-amber-600 dark:text-amber-400 font-medium">
                              In cooldown
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void fetchAccountQuota(acc.id, true)}
                        disabled={isLoading}
                        className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--surface)] flex items-center justify-center hover:bg-[var(--surface-elevated)] disabled:opacity-50"
                        title="Refresh quota"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
                      </button>

                      <Switch
                        checked={isActive}
                        onChange={(val) => void toggleAccountStatus(acc.id, val)}
                        title={isActive ? "Disable account" : "Enable account"}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border border-transparent transition-colors ${
                          isActive ? "bg-emerald-500" : "bg-[var(--border)]"
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform mt-0.25 ${
                            isActive ? "translate-x-4" : "translate-x-0.5"
                          }`}
                        />
                      </Switch>
                    </div>
                  </div>

                  <div className="p-4 space-y-2.5">
                    {isLoading && visibleQuotas.length === 0 ? (
                      <div className="space-y-2 py-1" aria-hidden="true">
                        {Array.from({ length: 3 }).map((_, idx) => (
                          <div
                            key={idx}
                            className="flex items-center gap-3 py-2 px-2.5 rounded-2xl bg-[var(--bg)]/55 border border-[var(--border)]/60"
                          >
                            <Skeleton className="h-3.5 w-32" />
                            <div className="flex-1 space-y-1.5">
                              <Skeleton className="h-1.5 w-full rounded-full" />
                              <div className="flex justify-between">
                                <Skeleton className="h-2.5 w-14" />
                                <Skeleton className="h-2.5 w-8" />
                              </div>
                            </div>
                            <Skeleton className="h-6 w-16" />
                          </div>
                        ))}
                      </div>
                    ) : errMsg ? (
                      <div className="py-4 text-center text-xs text-[var(--status-err)]">{errMsg}</div>
                    ) : visibleQuotas.length === 0 ? (
                      <div className="py-4 text-center text-xs text-[var(--text-muted)]">
                        {qState?.message || "No quota buckets returned yet."}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {visibleQuotas.map((q) => {
                          const tone =
                            q.remaining > 70
                              ? { bar: "bg-emerald-500", text: "text-[var(--status-ok)]", dot: "bg-emerald-500" }
                              : q.remaining >= 30
                                ? { bar: "bg-amber-500", text: "text-amber-600 dark:text-amber-400", dot: "bg-amber-500" }
                                : { bar: "bg-rose-500", text: "text-[var(--status-err)]", dot: "bg-rose-500" };
                          const countdownStr = formatCountdown(q.resetAt);
                          const resetDateStr = formatResetDate(q.resetAt);

                          return (
                            <div
                              key={q.modelKey}
                              className="flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 py-2 px-2.5 rounded-2xl bg-[var(--bg)]/55 border border-[var(--border)]/60"
                            >
                              <div className="w-[calc(100%-2.25rem)] sm:w-40 min-w-0 flex items-center gap-2 order-1">
                                <span className={`h-2 w-2 rounded-full shrink-0 ${tone.dot}`} />
                                <span className="text-xs font-medium truncate" title={q.name}>
                                  {q.name}
                                </span>
                              </div>

                              <div className="w-full sm:flex-1 min-w-0 space-y-1 order-3 sm:order-2">
                                <div className="h-1.5 rounded-full bg-[var(--surface)] border border-[var(--border)] overflow-hidden">
                                  <div
                                    className={`h-full transition-all duration-300 ${tone.bar}`}
                                    style={{ width: `${Math.min(100, q.remaining)}%` }}
                                  />
                                </div>
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="text-[var(--text-muted)] font-mono">
                                    {q.used.toLocaleString()} / {q.total.toLocaleString()}
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <span className="sm:hidden text-[10px] text-[var(--text-muted)]">
                                      {countdownStr}
                                      {resetDateStr ? ` · ${resetDateStr}` : ""}
                                    </span>
                                    <span className={`font-mono font-semibold ${tone.text}`}>
                                      {q.remaining}%
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="hidden sm:block w-24 text-right shrink-0 sm:order-3">
                                <div className="text-[11px] font-medium">{countdownStr}</div>
                                {resetDateStr && (
                                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                                    {resetDateStr}
                                  </div>
                                )}
                              </div>

                              <button
                                type="button"
                                onClick={() => toggleHiddenQuota(q.modelKey)}
                                title="Hide this quota row"
                                className="h-6 w-6 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)] shrink-0 order-2 sm:order-4"
                              >
                                <EyeOff className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {hiddenList.length > 0 && (
                      <div className="pt-2 border-t border-[var(--border)] flex items-center gap-1.5 overflow-x-auto text-[11px] text-[var(--text-muted)]">
                        <Eye className="w-3.5 h-3.5 shrink-0" />
                        <span className="shrink-0">Hidden:</span>
                        {hiddenList.map((h) => (
                          <button
                            key={h.modelKey}
                            type="button"
                            onClick={() => toggleHiddenQuota(h.modelKey)}
                            className="px-2 py-0.5 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:text-[var(--text)] shrink-0"
                          >
                            {h.name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl px-5 py-3 shadow-[var(--card-shadow)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)]">
          <div>
            Showing <span className="font-medium text-[var(--text)]">{startIdx}</span> to{" "}
            <span className="font-medium text-[var(--text)]">{endIdx}</span> of{" "}
            <span className="font-medium text-[var(--text)]">{totalAccounts.toLocaleString()}</span>{" "}
            accounts
          </div>

          <div className="flex items-center gap-3">
            <SelectMenu
              value={String(pageSize)}
              onChange={(val) => {
                setPageSize(Number(val));
                setPage(0);
              }}
              options={[
                { value: "10", label: "10 / page" },
                { value: "20", label: "20 / page" },
                { value: "50", label: "50 / page" },
                { value: "100", label: "100 / page" },
              ]}
              buttonClassName="px-3 py-1.5 text-xs rounded-full border border-[var(--border)] bg-[var(--bg)]"
            />

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
              >
                Prev
              </button>
              <span className="px-2 font-mono">
                {page + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    </DashboardShell>
  );
}
