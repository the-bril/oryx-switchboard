"use client";

import { useMemo, useState, useEffect } from "react";
import { RefreshCw, Search } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { TableSkeletonRows } from "@/components/Skeleton";
import { gatewayFetch } from "@/lib/gateway";

interface UsageLogRow {
  id: string;
  providerId: string;
  accountId: string | null;
  accountName?: string | null;
  routingStrategy?: string;
  model: string;
  requestedModel: string;
  apiFormat: string;
  statusCode: number;
  errorType: string | null;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  ttftMs: number | null;
  createdAt: number;
}

export default function LogsPage() {
  const [logs, setLogs] = useState<UsageLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "ok" | "error">("all");
  const [formatFilter, setFormatFilter] = useState<"all" | "openai" | "anthropic">("all");

  const load = async () => {
    setLoading(true);
    try {
      const res = await gatewayFetch<{ logs: UsageLogRow[] }>("/admin/logs?limit=150");
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((l) => {
      if (statusFilter === "ok" && l.statusCode >= 400) return false;
      if (statusFilter === "error" && l.statusCode < 400) return false;
      if (formatFilter !== "all" && l.apiFormat !== formatFilter) return false;
      if (!q) return true;
      return (
        l.model.toLowerCase().includes(q) ||
        l.requestedModel.toLowerCase().includes(q) ||
        (l.accountName ?? "").toLowerCase().includes(q) ||
        (l.errorType ?? "").toLowerCase().includes(q)
      );
    });
  }, [logs, query, statusFilter, formatFilter]);

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Request Logs</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Metadata-only request ledger (prompts and responses are never stored).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-[160px]">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search model, account, error..."
                className="w-full sm:w-56 h-9 pl-8 pr-3.5 text-xs rounded-full border border-[var(--border)] bg-[var(--surface)]"
              />
            </div>
            <SelectMenu
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as "all" | "ok" | "error")}
              options={[
                { value: "all", label: "All Status" },
                { value: "ok", label: "2xx Success" },
                { value: "error", label: "4xx / 5xx Errors" },
              ]}
              buttonClassName="h-9 px-3.5 text-xs rounded-full border border-[var(--border)] bg-[var(--surface)]"
            />
            <SelectMenu
              value={formatFilter}
              onChange={(v) => setFormatFilter(v as "all" | "openai" | "anthropic")}
              options={[
                { value: "all", label: "All Formats" },
                { value: "openai", label: "OpenAI" },
                { value: "anthropic", label: "Anthropic" },
              ]}
              buttonClassName="h-9 px-3.5 text-xs rounded-full border border-[var(--border)] bg-[var(--surface)]"
            />
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="h-9 px-3.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--surface-elevated)] shadow-xs disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-x-auto shadow-[var(--card-shadow)]">
          <table className="w-full text-xs">
            <thead className="border-b border-[var(--border)] text-[var(--text-muted)] text-left">
              <tr>
                <th className="px-5 py-3 font-medium">Time</th>
                <th className="px-5 py-3 font-medium">Account</th>
                <th className="px-5 py-3 font-medium">Strategy</th>
                <th className="px-5 py-3 font-medium">Model</th>
                <th className="px-5 py-3 font-medium">Format</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">Tokens (In/Out)</th>
                <th className="px-5 py-3 font-medium">Duration (TTFT)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading && logs.length === 0 ? (
                <TableSkeletonRows rows={8} cols={8} />
              ) : filteredLogs.length ? (
                filteredLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-[var(--bg)]/60 transition-colors">
                    <td className="px-5 py-3 font-mono text-[var(--text-muted)]">
                      {new Date(l.createdAt).toLocaleTimeString()}
                    </td>
                    <td
                      className="px-5 py-3 font-mono font-medium max-w-[180px] truncate"
                      title={l.accountId ?? undefined}
                    >
                      {l.accountName || (l.accountId ? l.accountId.slice(0, 8) : l.providerId)}
                    </td>
                    <td className="px-5 py-3 font-mono text-[11px] text-[var(--text-muted)]">
                      {l.routingStrategy || "round_robin"}
                    </td>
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
                        {l.statusCode} {l.errorType ? `(${l.errorType})` : ""}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-mono">
                      {l.inputTokens} / {l.outputTokens}
                    </td>
                    <td className="px-5 py-3 font-mono text-[var(--text-muted)]">
                      {l.durationMs}ms {l.ttftMs ? `(${l.ttftMs}ms)` : ""}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-[var(--text-muted)]">
                    {logs.length === 0 ? "No request logs recorded." : "No logs match your filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </DashboardShell>
  );
}
