"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { Skeleton, TableSkeletonRows } from "@/components/Skeleton";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { getDisplayGatewayUrl, gatewayFetch } from "@/lib/gateway";

interface OverviewResponse {
  stats: {
    activeProviders: number;
    totalAccounts: number;
    activeAccounts: number;
    cooldownAccounts: number;
    activeApiKeys: number;
    recentRequests: number;
    recentErrorRate: number;
    recentTokens: number;
    avgLatencyMs: number;
  };
  recentLogs: Array<{
    id: string;
    providerId: string;
    model: string;
    apiFormat: string;
    statusCode: number;
    inputTokens: number;
    outputTokens: number;
    durationMs: number;
    createdAt: number;
  }>;
}

export default function OverviewPage() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [health, setHealth] = useState<{ status: string; providersImplemented: number } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const { toasts, pushToast, dismissToast } = useToast();

  const [gatewayBaseUrl, setGatewayBaseUrl] = useState("");

  useEffect(() => {
    setGatewayBaseUrl(getDisplayGatewayUrl());
    setLoading(true);
    Promise.all([
      gatewayFetch<OverviewResponse>("/admin/overview"),
      gatewayFetch<{ status: string; providersImplemented: number }>("/health"),
    ])
      .then(([ov, hl]) => {
        setData(ov);
        setHealth(hl);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const handleCopy = async (id: string, value: string, label: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedId(id);
      pushToast(`${label} copied`, "success");
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } else {
      pushToast("Failed to copy", "error");
    }
  };

  const endpoints = [
    { id: "openai", label: "OpenAI Base URL", value: `${gatewayBaseUrl}/v1` },
    { id: "anthropic", label: "Anthropic Base URL", value: gatewayBaseUrl },
    { id: "claude-env", label: "Claude Code Env", value: `ANTHROPIC_BASE_URL=${gatewayBaseUrl}` },
  ];

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Overview</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Gateway health, Antigravity account pool, and recent coding-agent traffic.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs font-medium px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--surface)] shadow-xs">
            <span
              className={`h-2 w-2 rounded-full ${
                health?.status === "ok" ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            {health ? `Gateway ${health.status}` : <Skeleton className="h-3.5 w-20" />}
          </div>
        </div>

        {error && (
          <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Recent Requests"
            value={(data?.stats.recentRequests ?? 0).toLocaleString()}
            sub={`${(100 - (data?.stats.recentErrorRate ?? 0)).toFixed(1)}% success · ${data?.stats.avgLatencyMs ?? 0}ms avg`}
            tone="var(--pastel-mint)"
            href="/usage"
            loading={loading && !data}
          />
          <StatCard
            label="Accounts (Active / Total)"
            value={`${data?.stats.activeAccounts ?? 0} / ${data?.stats.totalAccounts ?? 0}`}
            sub={`${data?.stats.cooldownAccounts ?? 0} in cooldown`}
            tone="var(--pastel-yellow)"
            href="/providers"
            loading={loading && !data}
          />
          <StatCard
            label="Active API Keys"
            value={data?.stats.activeApiKeys ?? 0}
            tone="var(--pastel-lavender)"
            href="/keys"
            loading={loading && !data}
          />
          <StatCard
            label="Recent Tokens (100 req)"
            value={(data?.stats.recentTokens ?? 0).toLocaleString()}
            sub={`Avg ${data?.stats.avgLatencyMs ?? 0}ms · ${data?.stats.recentErrorRate ?? 0}% err`}
            tone="var(--pastel-pink)"
            href="/usage"
            loading={loading && !data}
          />
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-semibold">Universal API Endpoints</div>
              <Link
                href="/cli-tools"
                className="text-xs font-medium px-3 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                CLI Tool Setup →
              </Link>
            </div>
            <div className="space-y-2 text-xs font-mono">
              {endpoints.map((ep) => (
                <div
                  key={ep.id}
                  onClick={() => void handleCopy(ep.id, ep.value, ep.label)}
                  className="group flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[var(--bg)] border border-[var(--border)] hover:border-[var(--text-muted)]/40 cursor-pointer transition-colors"
                  title="Click to copy"
                >
                  <span className="truncate">
                    <span className="text-[var(--text-muted)]">{ep.label}: </span>
                    <span>{ep.value}</span>
                  </span>
                  <span className="shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text)]">
                    {copiedId === ep.id ? (
                      <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 flex flex-col justify-between space-y-4 shadow-[var(--card-shadow)]">
            <div className="space-y-1.5">
              <div className="text-sm font-semibold">Quick Actions</div>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                Connect an Antigravity account, create model fallback combos, issue an internal API
                key, or generate CLI tool configs.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link
                href="/providers"
                className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium hover:bg-[var(--surface-elevated)] transition-colors"
              >
                Connect Antigravity
              </Link>
              <Link
                href="/combos"
                className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium hover:bg-[var(--surface-elevated)] transition-colors"
              >
                Manage Combos
              </Link>
              <Link
                href="/keys"
                className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium hover:bg-[var(--surface-elevated)] transition-colors"
              >
                Create API Key
              </Link>
              <Link
                href="/playground"
                className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold hover:opacity-90 transition-opacity"
              >
                Open Playground
              </Link>
            </div>
          </div>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
          <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
            <span className="text-base font-semibold tracking-tight">Recent Requests</span>
            <Link
              href="/logs"
              className="text-xs font-medium px-3 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
            >
              View all →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--text-muted)] text-left">
                <tr>
                  <th className="px-5 py-3 font-medium">Provider</th>
                  <th className="px-5 py-3 font-medium">Model</th>
                  <th className="px-5 py-3 font-medium">Format</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Tokens</th>
                  <th className="px-5 py-3 font-medium">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {loading && !data ? (
                  <TableSkeletonRows rows={5} cols={6} />
                ) : data?.recentLogs.length ? (
                  data.recentLogs.map((l) => (
                    <tr key={l.id} className="hover:bg-[var(--bg)]/60 transition-colors">
                      <td className="px-5 py-3 font-mono font-medium">{l.providerId}</td>
                      <td className="px-5 py-3 font-mono">{l.model}</td>
                      <td className="px-5 py-3 uppercase text-[var(--text-muted)]">{l.apiFormat}</td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                            l.statusCode < 400
                              ? "bg-emerald-500/15 text-[var(--status-ok)]"
                              : "bg-rose-500/15 text-[var(--status-err)]"
                          }`}
                        >
                          {l.statusCode}
                        </span>
                      </td>
                      <td className="px-5 py-3 font-mono">
                        {l.inputTokens + l.outputTokens}
                      </td>
                      <td className="px-5 py-3 font-mono text-[var(--text-muted)]">
                        {l.durationMs}ms
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-[var(--text-muted)]">
                      No requests logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}

function StatCard({
  label,
  value,
  sub,
  tone,
  href,
  loading,
}: {
  label: string;
  value: string | number;
  sub?: string;
  tone: string;
  href: string;
  loading?: boolean;
}) {
  return (
    <Link
      href={href}
      style={{ backgroundColor: tone }}
      className="group rounded-3xl p-5 flex flex-col justify-between min-h-[132px] transition-transform hover:-translate-y-0.5 shadow-[var(--card-shadow)]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs font-medium text-[var(--text)]/80">{label}</div>
        <span className="h-8 w-8 shrink-0 rounded-full bg-[var(--surface)] text-[var(--text)] flex items-center justify-center shadow-xs group-hover:scale-105 transition-transform">
          <ArrowUpRight className="w-4 h-4" />
        </span>
      </div>
      <div className="pt-3">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-8 w-24 bg-black/10 dark:bg-white/10" />
            <Skeleton className="h-3 w-32 bg-black/10 dark:bg-white/10" />
          </div>
        ) : (
          <>
            <div className="text-2xl md:text-3xl font-bold tracking-tight">{value}</div>
            {sub && <div className="text-[11px] text-[var(--text)]/70 mt-1">{sub}</div>}
          </>
        )}
      </div>
    </Link>
  );
}
