"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Play, RefreshCw } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { TableSkeletonRows } from "@/components/Skeleton";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { gatewayFetch } from "@/lib/gateway";

interface ModelItem {
  id: string;
  displayName: string;
  providerId: string;
  contextWindow: number;
  maxOutputTokens: number;
  available: boolean;
  capabilities: {
    streaming: boolean;
    toolCalling: boolean;
    reasoning: boolean;
    vision: boolean;
  };
}

export default function ModelsPage() {
  const [models, setModels] = useState<ModelItem[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const { toasts, pushToast, dismissToast } = useToast();

  const loadModels = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await gatewayFetch<{
        models: ModelItem[];
        source?: string;
        error?: string;
      }>(`/admin/models${refresh ? "?refresh=1" : ""}`);
      setModels(res.models);
      setSource(res.source ?? null);
      if (res.error) setError(res.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load models");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadModels(false);
  }, [loadModels]);

  const filtered = models.filter(
    (m) =>
      m.id.toLowerCase().includes(query.toLowerCase()) ||
      m.providerId.toLowerCase().includes(query.toLowerCase()) ||
      m.displayName.toLowerCase().includes(query.toLowerCase()),
  );

  const handleCopyModel = async (qualifiedId: string) => {
    const ok = await copyToClipboard(qualifiedId);
    if (ok) {
      setCopiedModel(qualifiedId);
      pushToast(`Copied ${qualifiedId}`, "success");
      setTimeout(() => setCopiedModel((prev) => (prev === qualifiedModelId(qualifiedId) ? null : prev)), 1500);
    } else {
      pushToast("Failed to copy model ID", "error");
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Model Catalog</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Live model list fetched from your connected Antigravity accounts
              {source ? ` (${source})` : ""}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => void loadModels(true)}
              disabled={loading}
              className="h-9 px-3.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--surface-elevated)] disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter models..."
              className="flex-1 sm:flex-none min-w-0 sm:w-56 px-4 py-2 text-sm rounded-full border border-[var(--border)] bg-[var(--surface)] shadow-xs"
            />
          </div>
        </div>

        {error && (
          <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--text-muted)] text-left">
                <tr>
                  <th className="px-5 py-3 font-medium">Qualified Model ID</th>
                  <th className="px-5 py-3 font-medium">Display Name</th>
                  <th className="px-5 py-3 font-medium">Context</th>
                  <th className="px-5 py-3 font-medium">Capabilities</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {loading && models.length === 0 ? (
                  <TableSkeletonRows rows={7} cols={6} />
                ) : filtered.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-8 text-center text-[var(--text-muted)]">
                      {models.length === 0
                        ? "No live models available yet. Connect or test an active Antigravity account in Providers."
                        : "No models match your filter."}
                    </td>
                  </tr>
                ) : (
                  filtered.map((m) => {
                    const qualifiedId = `${m.providerId}/${m.id}`;
                    return (
                      <tr key={qualifiedId} className="hover:bg-[var(--bg)]/60 transition-colors">
                        <td className="px-5 py-3 font-mono font-medium">{qualifiedId}</td>
                        <td className="px-5 py-3">{m.displayName}</td>
                        <td className="px-5 py-3 font-mono text-[var(--text-muted)]">
                          {Math.round(m.contextWindow / 1000)}k
                        </td>
                        <td className="px-5 py-3 space-x-1.5 font-mono text-[10px]">
                          {m.capabilities.streaming && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-mint)] text-[var(--text)]">
                              stream
                            </span>
                          )}
                          {m.capabilities.toolCalling && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-yellow)] text-[var(--text)]">
                              tools
                            </span>
                          )}
                          {m.capabilities.reasoning && (
                            <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-lavender)] text-[var(--text)]">
                              thinking
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3">
                          <span
                            className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                              m.available
                                ? "bg-emerald-500/15 text-[var(--status-ok)]"
                                : "bg-[var(--bg)] text-[var(--text-muted)]"
                            }`}
                          >
                            {m.available ? "active" : "no account"}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void handleCopyModel(qualifiedId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                            title="Copy model ID"
                          >
                            {copiedModel === qualifiedId ? (
                              <Check className="w-3 h-3 text-[var(--status-ok)]" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Copy
                          </button>
                          <Link
                            href={`/playground?model=${encodeURIComponent(qualifiedId)}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                            title="Test in Playground"
                          >
                            <Play className="w-3 h-3" />
                            Test
                          </Link>
                        </td>
                      </tr>
                    );
                  })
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

function qualifiedModelId(id: string) {
  return id;
}
