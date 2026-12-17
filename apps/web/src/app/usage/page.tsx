"use client";

import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { ChevronRight, RefreshCw, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { Skeleton, TableSkeletonRows } from "@/components/Skeleton";
import { gatewayFetch } from "@/lib/gateway";

type Period = "today" | "24h" | "7d" | "30d" | "60d" | "all";
type GroupMode = "model" | "account" | "apiKey" | "endpoint";
type ViewMode = "costs" | "tokens";

interface BucketItem {
  key: string;
  rawModel: string;
  provider: string;
  accountName?: string;
  connectionId?: string | null;
  keyName?: string;
  apiKeyMasked?: string | null;
  endpoint?: string;
  requests: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost: number;
  totalCost: number;
  inputCost: number;
  cachedCost: number;
  outputCost: number;
  lastUsed: number | null;
}

interface GroupedBucket {
  groupKey: string;
  summary: Omit<BucketItem, "key" | "rawModel" | "provider">;
  items: BucketItem[];
}

interface UsageStatsResponse {
  period: Period;
  totalRequests: number;
  errorRequests: number;
  avgDurationMs: number;
  totalPromptTokens: number;
  totalCachedTokens: number;
  totalCompletionTokens: number;
  totalReasoningTokens: number;
  totalCost: number;
  series: Array<{
    label: string;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    cost: number;
  }>;
  recentRequests: Array<{
    id: string;
    model: string;
    provider: string;
    status: "ok" | "error";
    statusCode: number;
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
    ttftMs: number | null;
    timestamp: number;
  }>;
  byModel: Record<string, Omit<BucketItem, "key" | "totalTokens" | "totalCost">>;
  byAccount: Record<string, Omit<BucketItem, "key" | "totalTokens" | "totalCost">>;
  byApiKey: Record<string, Omit<BucketItem, "key" | "totalTokens" | "totalCost">>;
  byEndpoint: Record<string, Omit<BucketItem, "key" | "totalTokens" | "totalCost">>;
}

interface UsageDetailRow {
  id: string;
  timestamp: number;
  provider: string;
  model: string;
  requestedModel: string;
  endpoint: string;
  apiFormat: string;
  routingStrategy: string;
  accountId: string | null;
  accountName: string | null;
  apiKeyName: string;
  apiKeyPrefix: string | null;
  status: "success" | "error";
  statusCode: number;
  errorType: string | null;
  tokens: {
    inputTokens: number;
    cachedTokens: number;
    reasoningTokens: number;
    outputTokens: number;
  };
  latency: {
    ttft: number;
    total: number;
  };
  cost: number;
}

const PERIOD_OPTIONS: Array<{ value: Period; label: string }> = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
  { value: "all", label: "All" },
];

const GROUP_OPTIONS: Array<{ value: GroupMode; label: string }> = [
  { value: "model", label: "Usage by Model" },
  { value: "account", label: "Usage by Account" },
  { value: "apiKey", label: "Usage by API Key" },
  { value: "endpoint", label: "Usage by Endpoint" },
];

const fmtNum = (n: number | undefined) => new Intl.NumberFormat().format(n ?? 0);
const fmtCost = (n: number | undefined) => `$${(n ?? 0).toFixed(n && n > 0 && n < 0.01 ? 4 : 2)}`;

function formatRelative(ts: number | null) {
  if (!ts) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

function normalizeItems(
  raw: Record<string, Omit<BucketItem, "key" | "totalTokens" | "totalCost">> | undefined,
  sortBy: string,
  sortOrder: "asc" | "desc",
): BucketItem[] {
  const list: BucketItem[] = Object.entries(raw ?? {}).map(([key, item]) => ({
    ...item,
    key,
    totalTokens: (item.promptTokens ?? 0) + (item.completionTokens ?? 0),
    totalCost: item.cost ?? 0,
  }));

  list.sort((a, b) => {
    const av = (a as unknown as Record<string, unknown>)[sortBy];
    const bv = (b as unknown as Record<string, unknown>)[sortBy];
    const aNorm = typeof av === "string" ? av.toLowerCase() : Number(av ?? 0);
    const bNorm = typeof bv === "string" ? bv.toLowerCase() : Number(bv ?? 0);
    if (aNorm < bNorm) return sortOrder === "asc" ? -1 : 1;
    if (aNorm > bNorm) return sortOrder === "asc" ? 1 : -1;
    return 0;
  });

  return list;
}

function groupItems(items: BucketItem[], mode: GroupMode): GroupedBucket[] {
  const groups = new Map<string, GroupedBucket>();

  for (const item of items) {
    const groupKey =
      mode === "model"
        ? item.rawModel || "Unknown Model"
        : mode === "account"
          ? item.accountName || `Account ${item.connectionId?.slice(0, 8) ?? "N/A"}`
          : mode === "apiKey"
            ? item.apiKeyMasked
              ? `${item.keyName} (${item.apiKeyMasked}...)`
              : item.keyName || "Unknown Key"
            : item.endpoint || "Unknown Endpoint";

    let g = groups.get(groupKey);
    if (!g) {
      g = {
        groupKey,
        summary: {
          requests: 0,
          promptTokens: 0,
          cachedTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          cost: 0,
          totalCost: 0,
          inputCost: 0,
          cachedCost: 0,
          outputCost: 0,
          lastUsed: null,
        },
        items: [],
      };
      groups.set(groupKey, g);
    }

    g.summary.requests += item.requests;
    g.summary.promptTokens += item.promptTokens;
    g.summary.cachedTokens += item.cachedTokens;
    g.summary.completionTokens += item.completionTokens;
    g.summary.totalTokens += item.totalTokens;
    g.summary.cost += item.cost;
    g.summary.totalCost += item.totalCost;
    g.summary.inputCost += item.inputCost;
    g.summary.cachedCost += item.cachedCost;
    g.summary.outputCost += item.outputCost;
    if (item.lastUsed && (!g.summary.lastUsed || item.lastUsed > g.summary.lastUsed)) {
      g.summary.lastUsed = item.lastUsed;
    }
    g.items.push(item);
  }

  return [...groups.values()];
}

function UsagePageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const activeTab = searchParams.get("tab") === "details" ? "details" : "overview";

  const [period, setPeriod] = useState<Period>("today");
  const [stats, setStats] = useState<UsageStatsResponse | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  const [groupMode, setGroupMode] = useState<GroupMode>("model");
  const [viewMode, setViewMode] = useState<ViewMode>("costs");
  const [sortBy, setSortBy] = useState<string>("requests");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [, setTick] = useState(0);

  const setTab = (tab: "overview" | "details") => {
    const next = new URLSearchParams(searchParams.toString());
    next.set("tab", tab);
    router.push(`/usage?${next.toString()}`, { scroll: false });
  };

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    setStatsError(null);
    try {
      const tzOffset = new Date().getTimezoneOffset();
      const res = await gatewayFetch<UsageStatsResponse>(
        `/admin/usage/stats?period=${period}&tzOffset=${tzOffset}`,
      );
      setStats(res);
    } catch (err) {
      setStatsError(err instanceof Error ? err.message : "Failed to load usage statistics");
    } finally {
      setLoadingStats(false);
    }
  }, [period]);

  useEffect(() => {
    if (activeTab === "overview") {
      void loadStats();
    }
  }, [activeTab, loadStats]);

  // Keep relative timestamps in Recent Requests fresh
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(id);
  }, []);

  // Persist expanded accordion state per grouping mode
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`oryx_usage_expanded:${groupMode}`);
      if (raw) {
        const keys = JSON.parse(raw) as string[];
        const next: Record<string, boolean> = {};
        for (const k of keys) next[k] = true;
        setExpanded(next);
      } else {
        setExpanded({});
      }
    } catch {
      setExpanded({});
    }
  }, [groupMode]);

  const toggleGroup = (groupKey: string) => {
    setExpanded((prev) => {
      const next = { ...prev, [groupKey]: !prev[groupKey] };
      try {
        const activeKeys = Object.entries(next)
          .filter(([, v]) => v)
          .map(([k]) => k);
        window.localStorage.setItem(`oryx_usage_expanded:${groupMode}`, JSON.stringify(activeKeys));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const toggleSort = (field: string) => {
    if (sortBy === field) {
      setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortOrder(field === "rawModel" || field === "accountName" || field === "keyName" || field === "endpoint" ? "asc" : "desc");
    }
  };

  const grouped = useMemo(() => {
    if (!stats) return [];
    const map =
      groupMode === "model"
        ? stats.byModel
        : groupMode === "account"
          ? stats.byAccount
          : groupMode === "apiKey"
            ? stats.byApiKey
            : stats.byEndpoint;
    return groupItems(normalizeItems(map, sortBy, sortOrder), groupMode);
  }, [stats, groupMode, sortBy, sortOrder]);

  const topModels = useMemo(() => {
    if (!stats) return [];
    const map = new Map<string, { model: string; tokens: number; requests: number }>();
    for (const item of Object.values(stats.byModel ?? {})) {
      const prev = map.get(item.rawModel) ?? { model: item.rawModel, tokens: 0, requests: 0 };
      prev.tokens += (item.promptTokens ?? 0) + (item.completionTokens ?? 0);
      prev.requests += item.requests ?? 0;
      map.set(item.rawModel, prev);
    }
    return [...map.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 6);
  }, [stats]);

  const maxChartTokens = useMemo(() => {
    if (!stats?.series?.length) return 1;
    return Math.max(1, ...stats.series.map((s) => s.inputTokens + s.outputTokens));
  }, [stats]);

  const metricCols =
    viewMode === "tokens"
      ? [
          { field: "promptTokens", label: "Input Tokens" },
          { field: "cachedTokens", label: "Cached" },
          { field: "completionTokens", label: "Output Tokens" },
          { field: "totalTokens", label: "Total Tokens" },
        ]
      : [
          { field: "inputCost", label: "Input Cost" },
          { field: "cachedCost", label: "Cached Cost" },
          { field: "outputCost", label: "Output Cost" },
          { field: "cost", label: "Total Cost" },
        ];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Usage Analytics</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Token consumption, estimated costs, per-model breakdown, and live request history.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xs">
              {(["overview", "details"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setTab(tab)}
                  className={`px-4 py-1.5 rounded-full text-xs font-semibold capitalize transition-colors ${
                    activeTab === tab
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {activeTab === "overview" && (
              <>
                <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xs max-w-full overflow-x-auto">
                  {PERIOD_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setPeriod(opt.value)}
                      disabled={loadingStats}
                      className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                        period === opt.value
                          ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void loadStats()}
                  disabled={loadingStats}
                  className="h-9 px-3.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--surface-elevated)] disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingStats ? "animate-spin" : ""}`} />
                  Refresh
                </button>
              </>
            )}
          </div>
        </div>

        {activeTab === "overview" ? (
          <>
            {statsError && (
              <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
                {statsError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              <KpiCard
                label="Total Requests"
                value={fmtNum(stats?.totalRequests)}
                sub={stats ? `${stats.errorRequests} errors · ${stats.avgDurationMs}ms avg` : undefined}
                tone="var(--pastel-mint)"
                loading={loadingStats && !stats}
              />
              <KpiCard
                label="Total Input Tokens"
                value={fmtNum(stats?.totalPromptTokens)}
                tone="var(--pastel-lavender)"
                loading={loadingStats && !stats}
              />
              <KpiCard
                label="Cached Tokens"
                value={fmtNum(stats?.totalCachedTokens)}
                tone="var(--bg)"
                loading={loadingStats && !stats}
              />
              <KpiCard
                label="Output Tokens"
                value={fmtNum(stats?.totalCompletionTokens)}
                tone="var(--pastel-yellow)"
                loading={loadingStats && !stats}
              />
              <KpiCard
                label="Est. Cost"
                value={`~${fmtCost(stats?.totalCost)}`}
                sub="Estimated, not actual billing"
                tone="var(--pastel-pink)"
                loading={loadingStats && !stats}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] gap-4">
              <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 shadow-[var(--card-shadow)] flex flex-col justify-between gap-5">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold">Token Traffic Over Time</div>
                      <p className="text-xs text-[var(--text-muted)]">
                        {period === "today" || period === "24h" ? "Hourly" : "Daily"} input + output tokens
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/80" />
                        Input
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="h-2.5 w-2.5 rounded-full bg-violet-500/80" />
                        Output
                      </span>
                    </div>
                  </div>

                  {loadingStats && !stats ? (
                    <div className="h-44 flex items-end gap-2 pt-4" aria-hidden="true">
                      {[45, 72, 38, 90, 62, 50, 82, 34, 68, 55, 76, 48].map((h, i) => (
                        <Skeleton key={i} className="flex-1 rounded-t-lg" />
                      ))}
                    </div>
                  ) : !stats?.series?.length ? (
                    <div className="h-44 flex items-center justify-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border)] rounded-2xl">
                      No traffic recorded in this period yet.
                    </div>
                  ) : (
                    <div className="h-44 flex items-end gap-1.5 pt-4 overflow-x-auto">
                      {stats.series.map((bucket, idx) => {
                        const total = bucket.inputTokens + bucket.outputTokens;
                        const totalH = Math.max(4, Math.round((total / maxChartTokens) * 140));
                        const inH = total > 0 ? Math.round((bucket.inputTokens / total) * totalH) : 0;
                        const outH = Math.max(0, totalH - inH);
                        return (
                          <div
                            key={`${period}-${bucket.label}-${idx}`}
                            className="flex-1 min-w-[20px] flex flex-col items-center gap-1 group"
                            title={`${bucket.label}: ${fmtNum(bucket.requests)} req · ${fmtNum(bucket.inputTokens)} in / ${fmtNum(bucket.outputTokens)} out (${fmtCost(bucket.cost)})`}
                          >
                            <div className="w-full max-w-[28px] flex flex-col justify-end rounded-t-lg overflow-hidden bg-[var(--bg)] h-[140px]">
                              <div
                                className="w-full flex flex-col justify-end animate-bar-y transition-transform duration-300 group-hover:scale-x-105"
                                style={{
                                  height: `${totalH}px`,
                                  animationDelay: `${Math.min(idx * 25, 350)}ms`,
                                }}
                              >
                                <div
                                  className="w-full bg-violet-500/75 group-hover:bg-violet-500 transition-all duration-300"
                                  style={{ height: `${outH}px` }}
                                />
                                <div
                                  className="w-full bg-emerald-500/75 group-hover:bg-emerald-500 transition-all duration-300"
                                  style={{ height: `${inH}px` }}
                                />
                              </div>
                            </div>
                            <span className="text-[10px] font-mono text-[var(--text-muted)] truncate max-w-full">
                              {bucket.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {topModels.length > 0 && (
                  <div className="pt-4 border-t border-[var(--border)] space-y-2.5">
                    <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                      Top Models by Tokens
                    </div>
                    <div className="space-y-2">
                      {topModels.map((m, idx) => {
                        const maxM = topModels[0]?.tokens || 1;
                        const pct = Math.max(3, Math.round((m.tokens / maxM) * 100));
                        return (
                          <div key={`${period}-${m.model}`} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-mono truncate max-w-[60%]">{m.model}</span>
                              <span className="font-mono text-[var(--text-muted)]">
                                {fmtNum(m.tokens)} tok · {fmtNum(m.requests)} req
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-[var(--bg)] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-[var(--accent)] animate-bar-x transition-all duration-500"
                                style={{
                                  width: `${pct}%`,
                                  animationDelay: `${idx * 45}ms`,
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-4 shadow-[var(--card-shadow)] flex flex-col h-[380px] lg:h-auto lg:max-h-[430px]">
                <div className="px-1 pb-2.5 border-b border-[var(--border)] flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide">
                    Recent Requests
                  </span>
                  <span className="text-[11px] font-mono text-[var(--text-muted)]">
                    {stats?.recentRequests.length ?? 0}
                  </span>
                </div>
                {stats?.recentRequests.length ? (
                  <div className="flex-1 overflow-y-auto mt-1">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-[var(--surface)] text-[var(--text-muted)] border-b border-[var(--border)]">
                        <tr>
                          <th className="py-2 text-left font-medium w-3" />
                          <th className="py-2 text-left font-medium">Model</th>
                          <th className="py-2 text-right font-medium whitespace-nowrap">In / Out</th>
                          <th className="py-2 text-right font-medium">When</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {stats.recentRequests.map((req) => (
                          <tr key={req.id} className="hover:bg-[var(--bg)]/60">
                            <td className="py-2 pr-1">
                              <span
                                className={`block w-2 h-2 rounded-full ${
                                  req.status === "ok" ? "bg-emerald-500" : "bg-rose-500"
                                }`}
                              />
                            </td>
                            <td className="py-2 font-mono truncate max-w-[130px]" title={req.model}>
                              {req.model}
                            </td>
                            <td className="py-2 text-right font-mono whitespace-nowrap">
                              <span className="text-[var(--status-ok)]">{fmtNum(req.promptTokens)}↑</span>{" "}
                              <span className="text-[var(--text-muted)]">{fmtNum(req.completionTokens)}↓</span>
                            </td>
                            <td className="py-2 text-right text-[var(--text-muted)] whitespace-nowrap pl-2">
                              {formatRelative(req.timestamp)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-xs text-[var(--text-muted)]">
                    No requests yet.
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <SelectMenu
                  value={groupMode}
                  onChange={(v) => setGroupMode(v as GroupMode)}
                  options={GROUP_OPTIONS}
                  buttonClassName="px-4 py-2 text-xs font-medium rounded-full border border-[var(--border)] bg-[var(--surface)] shadow-xs min-w-0 sm:min-w-[200px]"
                />
                <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xs">
                  {(["costs", "tokens"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setViewMode(mode)}
                      className={`px-3.5 py-1 rounded-full text-xs font-medium capitalize transition-colors ${
                        viewMode === mode
                          ? "bg-[var(--accent)] text-[var(--accent-contrast)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="border-b border-[var(--border)] text-[var(--text-muted)] bg-[var(--bg)]/60">
                      <tr>
                        <SortableTh
                          label={
                            groupMode === "model"
                              ? "Model"
                              : groupMode === "account"
                                ? "Account"
                                : groupMode === "apiKey"
                                  ? "API Key"
                                  : "Endpoint"
                          }
                          field={
                            groupMode === "model"
                              ? "rawModel"
                              : groupMode === "account"
                                ? "accountName"
                                : groupMode === "apiKey"
                                  ? "keyName"
                                  : "endpoint"
                          }
                          sortBy={sortBy}
                          sortOrder={sortOrder}
                          onSort={toggleSort}
                        />
                        {groupMode !== "model" && (
                          <SortableTh
                            label="Model"
                            field="rawModel"
                            sortBy={sortBy}
                            sortOrder={sortOrder}
                            onSort={toggleSort}
                          />
                        )}
                        <SortableTh
                          label="Provider"
                          field="provider"
                          sortBy={sortBy}
                          sortOrder={sortOrder}
                          onSort={toggleSort}
                        />
                        <SortableTh
                          label="Requests"
                          field="requests"
                          align="right"
                          sortBy={sortBy}
                          sortOrder={sortOrder}
                          onSort={toggleSort}
                        />
                        <SortableTh
                          label="Last Used"
                          field="lastUsed"
                          align="right"
                          sortBy={sortBy}
                          sortOrder={sortOrder}
                          onSort={toggleSort}
                        />
                        {metricCols.map((col) => (
                          <SortableTh
                            key={col.field}
                            label={col.label}
                            field={col.field}
                            align="right"
                            sortBy={sortBy}
                            sortOrder={sortOrder}
                            onSort={toggleSort}
                          />
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {loadingStats && !stats ? (
                        <TableSkeletonRows
                          rows={5}
                          cols={groupMode === "model" ? 8 : 9}
                        />
                      ) : grouped.length === 0 ? (
                        <tr>
                          <td
                            colSpan={groupMode === "model" ? 8 : 9}
                            className="px-5 py-8 text-center text-[var(--text-muted)]"
                          >
                            No usage recorded in this period.
                          </td>
                        </tr>
                      ) : (
                        grouped.map((g) => {
                          const isOpen = Boolean(expanded[g.groupKey]);
                          return (
                            <Fragment key={g.groupKey}>
                              <tr
                                onClick={() => toggleGroup(g.groupKey)}
                                className="cursor-pointer hover:bg-[var(--bg)]/70 transition-colors font-medium"
                              >
                                <td className="px-5 py-3">
                                  <div className="flex items-center gap-2">
                                    <ChevronRight
                                      className={`w-4 h-4 text-[var(--text-muted)] transition-transform ${
                                        isOpen ? "rotate-90" : ""
                                      }`}
                                    />
                                    <span className="font-mono">{g.groupKey}</span>
                                  </div>
                                </td>
                                {groupMode !== "model" && (
                                  <td className="px-5 py-3 text-[var(--text-muted)]">—</td>
                                )}
                                <td className="px-5 py-3 text-[var(--text-muted)]">—</td>
                                <td className="px-5 py-3 text-right font-mono">{fmtNum(g.summary.requests)}</td>
                                <td className="px-5 py-3 text-right text-[var(--text-muted)] whitespace-nowrap">
                                  {formatRelative(g.summary.lastUsed)}
                                </td>
                                <MetricCells item={g.summary} viewMode={viewMode} />
                              </tr>
                              {isOpen &&
                                g.items.map((item) => (
                                  <tr
                                    key={item.key}
                                    className="bg-[var(--bg)]/35 hover:bg-[var(--bg)]/60 transition-colors"
                                  >
                                    <td className="px-5 py-2.5 pl-11 font-mono text-[var(--text-muted)]">
                                      {groupMode === "model"
                                        ? item.rawModel
                                        : groupMode === "account"
                                          ? item.accountName
                                          : groupMode === "apiKey"
                                            ? item.keyName
                                            : item.endpoint}
                                    </td>
                                    {groupMode !== "model" && (
                                      <td className="px-5 py-2.5 font-mono">{item.rawModel}</td>
                                    )}
                                    <td className="px-5 py-2.5">
                                      <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-mint)] text-[11px] font-mono">
                                        {item.provider}
                                      </span>
                                    </td>
                                    <td className="px-5 py-2.5 text-right font-mono">
                                      {fmtNum(item.requests)}
                                    </td>
                                    <td className="px-5 py-2.5 text-right text-[var(--text-muted)] whitespace-nowrap">
                                      {formatRelative(item.lastUsed)}
                                    </td>
                                    <MetricCells item={item} viewMode={viewMode} />
                                  </tr>
                                ))}
                            </Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        ) : (
          <UsageDetailsTab />
        )}
      </div>
    </DashboardShell>
  );
}

function MetricCells({
  item,
  viewMode,
}: {
  item: {
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    totalTokens: number;
    inputCost: number;
    cachedCost: number;
    outputCost: number;
    totalCost: number;
  };
  viewMode: ViewMode;
}) {
  if (viewMode === "tokens") {
    return (
      <>
        <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
          {fmtNum(item.promptTokens)}
        </td>
        <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
          {item.cachedTokens ? fmtNum(item.cachedTokens) : "—"}
        </td>
        <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
          {fmtNum(item.completionTokens)}
        </td>
        <td className="px-5 py-3 text-right font-mono font-semibold">{fmtNum(item.totalTokens)}</td>
      </>
    );
  }
  return (
    <>
      <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
        {fmtCost(item.inputCost)}
      </td>
      <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
        {item.cachedCost > 0 ? fmtCost(item.cachedCost) : "—"}
      </td>
      <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
        {fmtCost(item.outputCost)}
      </td>
      <td className="px-5 py-3 text-right font-mono font-semibold text-amber-600 dark:text-amber-400">
        {fmtCost(item.totalCost)}
      </td>
    </>
  );
}

function SortableTh({
  label,
  field,
  align = "left",
  sortBy,
  sortOrder,
  onSort,
}: {
  label: string;
  field: string;
  align?: "left" | "right";
  sortBy: string;
  sortOrder: "asc" | "desc";
  onSort: (field: string) => void;
}) {
  return (
    <th
      onClick={() => onSort(field)}
      className={`px-5 py-3 font-medium cursor-pointer select-none hover:text-[var(--text)] whitespace-nowrap ${
        align === "right" ? "text-right" : "text-left"
      }`}
    >
      {label}
      <span className={`ml-1 ${sortBy === field ? "opacity-100" : "opacity-25"}`}>
        {sortBy === field ? (sortOrder === "asc" ? "↑" : "↓") : "↕"}
      </span>
    </th>
  );
}

function KpiCard({
  label,
  value,
  sub,
  tone,
  loading,
}: {
  label: string;
  value: string;
  sub?: string;
  tone: string;
  loading?: boolean;
}) {
  return (
    <div
      className="border border-[var(--border)] rounded-3xl p-5 flex flex-col items-center text-center gap-1 shadow-[var(--card-shadow)]"
      style={{ backgroundColor: tone }}
    >
      <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
        {label}
      </div>
      {loading ? (
        <Skeleton className="h-8 w-20 my-0.5 bg-black/10 dark:bg-white/10" />
      ) : (
        <>
          <div className="text-2xl font-bold tracking-tight truncate max-w-full" title={value}>
            {value}
          </div>
          {sub && <div className="text-[11px] text-[var(--text-muted)]">{sub}</div>}
        </>
      )}
    </div>
  );
}

function UsageDetailsTab() {
  const [rows, setRows] = useState<UsageDetailRow[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [selected, setSelected] = useState<UsageDetailRow | null>(null);

  const loadDetails = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (query.trim()) params.set("q", query.trim());
      if (startDate) params.set("startDate", startDate);
      if (endDate) params.set("endDate", endDate);
      const res = await gatewayFetch<{
        details: UsageDetailRow[];
        pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
      }>(`/admin/usage/details?${params.toString()}`);
      setRows(res.details);
      setTotalItems(res.pagination.totalItems);
      setTotalPages(res.pagination.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load request details");
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, query, startDate, endDate]);

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  const startIdx = totalItems > 0 ? (page - 1) * pageSize + 1 : 0;
  const endIdx = Math.min(page * pageSize, totalItems);

  return (
    <div className="space-y-4">
      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-4 shadow-[var(--card-shadow)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--text-muted)]">Search Model / Error</label>
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="e.g. gemini, claude..."
            className="w-full px-3.5 py-2 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--text-muted)]">Start Date</label>
          <input
            type="datetime-local"
            value={startDate}
            onChange={(e) => {
              setStartDate(e.target.value);
              setPage(1);
            }}
            className="w-full px-3.5 py-2 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-[var(--text-muted)]">End Date</label>
          <input
            type="datetime-local"
            value={endDate}
            onChange={(e) => {
              setEndDate(e.target.value);
              setPage(1);
            }}
            className="w-full px-3.5 py-2 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!query && !startDate && !endDate}
            onClick={() => {
              setQuery("");
              setStartDate("");
              setEndDate("");
              setPage(1);
            }}
            className="flex-1 px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-40"
          >
            Clear Filters
          </button>
          <button
            type="button"
            onClick={() => void loadDetails()}
            disabled={loading}
            className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs font-medium hover:bg-[var(--surface-elevated)]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
          {error}
        </div>
      )}

      <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left min-w-[880px]">
            <thead className="border-b border-[var(--border)] text-[var(--text-muted)]">
              <tr>
                <th className="px-5 py-3 font-medium">Timestamp</th>
                <th className="px-5 py-3 font-medium">Model</th>
                <th className="px-5 py-3 font-medium">Endpoint</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium text-right">Input</th>
                <th className="px-5 py-3 font-medium text-right">Cached</th>
                <th className="px-5 py-3 font-medium text-right">Output</th>
                <th className="px-5 py-3 font-medium">Latency</th>
                <th className="px-5 py-3 font-medium text-right">Est. Cost</th>
                <th className="px-5 py-3 font-medium text-center">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading && rows.length === 0 ? (
                <TableSkeletonRows rows={6} cols={10} />
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-5 py-8 text-center text-[var(--text-muted)]">
                    No request details found.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-[var(--bg)]/60 transition-colors">
                    <td className="px-5 py-3 whitespace-nowrap text-[var(--text-muted)]">
                      {new Date(r.timestamp).toLocaleString()}
                    </td>
                    <td className="px-5 py-3 font-mono max-w-[220px] truncate" title={r.model}>
                      {r.model}
                    </td>
                    <td className="px-5 py-3 font-mono text-[var(--text-muted)]">{r.endpoint}</td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                          r.statusCode < 400
                            ? "bg-emerald-500/15 text-[var(--status-ok)]"
                            : "bg-rose-500/15 text-[var(--status-err)]"
                        }`}
                      >
                        {r.statusCode}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right font-mono">{fmtNum(r.tokens.inputTokens)}</td>
                    <td className="px-5 py-3 text-right font-mono text-[var(--text-muted)]">
                      {r.tokens.cachedTokens > 0 ? fmtNum(r.tokens.cachedTokens) : "—"}
                    </td>
                    <td className="px-5 py-3 text-right font-mono">{fmtNum(r.tokens.outputTokens)}</td>
                    <td className="px-5 py-3 font-mono text-[var(--text-muted)] whitespace-nowrap">
                      TTFT {r.latency.ttft}ms / {r.latency.total}ms
                    </td>
                    <td className="px-5 py-3 text-right font-mono">{fmtCost(r.cost)}</td>
                    <td className="px-5 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => setSelected(r)}
                        className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)] font-medium"
                      >
                        Detail
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-5 py-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)]">
          <div>
            Showing <span className="font-medium text-[var(--text)]">{startIdx}</span> to{" "}
            <span className="font-medium text-[var(--text)]">{endIdx}</span> of{" "}
            <span className="font-medium text-[var(--text)]">{fmtNum(totalItems)}</span> results
          </div>
          <div className="flex items-center gap-3">
            <SelectMenu
              value={String(pageSize)}
              onChange={(val) => {
                setPageSize(Number(val));
                setPage(1);
              }}
              options={[
                { value: "10", label: "10 / page" },
                { value: "20", label: "20 / page" },
                { value: "50", label: "50 / page" },
              ]}
              buttonClassName="px-3 py-1.5 text-xs rounded-full border border-[var(--border)] bg-[var(--bg)]"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
              >
                Prev
              </button>
              <span className="px-2 font-mono">
                {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={selected !== null} onClose={() => setSelected(null)} className="relative z-50">
        <DialogBackdrop className="fixed inset-0 bg-black/40 backdrop-blur-[2px]" />
        <div className="fixed inset-0 flex justify-end">
          <DialogPanel className="w-full max-w-lg bg-[var(--surface)] border-l border-[var(--border)] h-full flex flex-col shadow-2xl">
            <div className="px-6 py-4 border-b border-[var(--border)] flex items-center justify-between">
              <DialogTitle className="text-base font-semibold">Request Details</DialogTitle>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {selected && (
              <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <MetaItem label="Request ID" value={selected.id} mono />
                  <MetaItem label="Timestamp" value={new Date(selected.timestamp).toLocaleString()} />
                  <MetaItem label="Model" value={selected.model} mono />
                  <MetaItem label="Requested Model" value={selected.requestedModel} mono />
                  <MetaItem label="Provider" value={selected.provider} mono />
                  <MetaItem label="Endpoint" value={selected.endpoint} mono />
                  <MetaItem label="Account" value={selected.accountName ?? "—"} />
                  <MetaItem
                    label="API Key"
                    value={
                      selected.apiKeyPrefix
                        ? `${selected.apiKeyName} (${selected.apiKeyPrefix}...)`
                        : selected.apiKeyName
                    }
                  />
                  <MetaItem
                    label="Status"
                    value={`${selected.statusCode}${selected.errorType ? ` (${selected.errorType})` : ""}`}
                  />
                  <MetaItem
                    label="Latency"
                    value={`TTFT ${selected.latency.ttft}ms / Total ${selected.latency.total}ms`}
                    mono
                  />
                  <MetaItem label="Input Tokens" value={fmtNum(selected.tokens.inputTokens)} mono />
                  <MetaItem label="Cached Tokens" value={fmtNum(selected.tokens.cachedTokens)} mono />
                  <MetaItem
                    label="Reasoning Tokens"
                    value={fmtNum(selected.tokens.reasoningTokens)}
                    mono
                  />
                  <MetaItem label="Output Tokens" value={fmtNum(selected.tokens.outputTokens)} mono />
                  <MetaItem label="Estimated Cost" value={fmtCost(selected.cost)} mono />
                  <MetaItem label="Routing Strategy" value={selected.routingStrategy} mono />
                </div>

                <div className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] leading-relaxed">
                  Metadata-only audit ledger: ORYX ROUTER never stores user prompts or model
                  responses in D1.
                </div>
              </div>
            )}
          </DialogPanel>
        </div>
      </Dialog>
    </div>
  );
}

function MetaItem({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="p-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)]/60 space-y-0.5">
      <div className="text-[11px] text-[var(--text-muted)]">{label}</div>
      <div className={`break-all font-medium ${mono ? "font-mono" : ""}`}>{value}</div>
    </div>
  );
}

export default function UsagePage() {
  return (
    <Suspense
      fallback={
        <DashboardShell>
          <div className="space-y-6">
            <div className="space-y-2">
              <Skeleton className="h-8 w-44" />
              <Skeleton className="h-4 w-72" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-28 rounded-3xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-3xl" />
          </div>
        </DashboardShell>
      }
    >
      <UsagePageInner />
    </Suspense>
  );
}
