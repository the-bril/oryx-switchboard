"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { Pencil, RotateCcw } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { Skeleton, TableSkeletonRows } from "@/components/Skeleton";
import { ToastStack, useToast } from "@/components/Toast";
import { gatewayFetch } from "@/lib/gateway";

interface AccountRow {
  id: string;
  providerId: string;
  name: string;
  authType: string;
  baseUrl: string | null;
  status: string;
  priority: number;
  weight: number;
  cooldownUntil: number | null;
  totalRequests: number;
  failedRequests: number;
  lastErrorMessage: string | null;
}

interface NineRouterConnection {
  provider: string;
  [key: string]: unknown;
}

interface BackupPreview {
  fileName: string;
  connections: NineRouterConnection[];
  byProvider: Record<string, number>;
}

const PAGE_SIZE = 50;
const IMPORT_BATCH_SIZE = 50;

export default function ProvidersPage() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [totalAccounts, setTotalAccounts] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [editTarget, setEditTarget] = useState<AccountRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editPriority, setEditPriority] = useState(100);
  const [editWeight, setEditWeight] = useState(1);
  const [savingEdit, setSavingEdit] = useState(false);
  const { toasts, pushToast, dismissToast } = useToast();
  const [routingInfo, setRoutingInfo] = useState<{
    strategy: string;
    stickyRoundRobinLimit: number;
    maxRetries: number;
    cursor: number;
    activeAccounts: number;
    cooldownAccounts: number;
  } | null>(null);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testAllProgress, setTestAllProgress] = useState<{
    done: number;
    total: number;
    passed: number;
    failed: number;
  } | null>(null);
  const cancelTestAllRef = useRef(false);

  const [backupPreview, setBackupPreview] = useState<BackupPreview | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
    imported: number;
    skipped: number;
  } | null>(null);

  const [oauthFlow, setOauthFlow] = useState<{
    authUrl: string;
    state: string;
    redirectUri: string;
    mode: "popup" | "loopback_paste";
    step: "waiting" | "exchanging" | "error";
    error?: string;
  } | null>(null);
  const [oauthCallbackInput, setOauthCallbackInput] = useState("");
  const oauthHandledRef = useRef(false);
  const oauthPopupRef = useRef<Window | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        provider: "antigravity",
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const [a, r] = await Promise.all([
        gatewayFetch<{ accounts: AccountRow[]; total?: number }>(
          `/admin/accounts?${params.toString()}`,
        ),
        gatewayFetch<{
          settings: { strategy: string; stickyRoundRobinLimit: number; maxRetries: number };
          state: { cursor: number };
          stats: { activeAccounts: number; cooldownAccounts: number };
        }>("/admin/settings/routing").catch(() => null),
      ]);
      setAccounts(a.accounts);
      setTotalAccounts(a.total ?? a.accounts.length);
      if (r) {
        setRoutingInfo({
          ...r.settings,
          cursor: r.state.cursor,
          activeAccounts: r.stats.activeAccounts,
          cooldownAccounts: r.stats.cooldownAccounts,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [page, searchQuery]);

  useEffect(() => {
    loadData().catch((err) => setFeedback(err.message));
  }, [loadData]);

  const handleBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setImportProgress(null);
    setFeedback(null);
    if (!file) {
      setBackupPreview(null);
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { providerConnections?: NineRouterConnection[] };
      const list = Array.isArray(parsed.providerConnections) ? parsed.providerConnections : [];
      if (list.length === 0) {
        setFeedback("No providerConnections array found in this JSON file.");
        setBackupPreview(null);
        return;
      }
      const byProvider: Record<string, number> = {};
      for (const item of list) {
        const key = String(item.provider || "unknown");
        byProvider[key] = (byProvider[key] ?? 0) + 1;
      }
      setBackupPreview({ fileName: file.name, connections: list, byProvider });
    } catch (err) {
      setFeedback(err instanceof Error ? `Invalid JSON: ${err.message}` : "Failed to parse JSON");
      setBackupPreview(null);
    }
  };

  const handleImportBackup = async () => {
    if (!backupPreview || importing) return;
    setImporting(true);
    setFeedback(null);
    const total = backupPreview.connections.length;
    let imported = 0;
    let skipped = 0;
    setImportProgress({ done: 0, total, imported: 0, skipped: 0 });

    try {
      for (let i = 0; i < total; i += IMPORT_BATCH_SIZE) {
        const batch = backupPreview.connections.slice(i, i + IMPORT_BATCH_SIZE);
        const res = await gatewayFetch<{ imported: number; skipped: number }>(
          "/admin/accounts/import-9router",
          {
            method: "POST",
            body: JSON.stringify({ connections: batch }),
          },
        );
        imported += res.imported;
        skipped += res.skipped;
        setImportProgress({
          done: Math.min(total, i + batch.length),
          total,
          imported,
          skipped,
        });
      }
      setFeedback(`9Router import complete: ${imported} accounts encrypted & saved, ${skipped} skipped.`);
      setPage(0);
      await loadData();
    } catch (err) {
      setFeedback(
        err instanceof Error
          ? `Import paused at ${imported} accounts: ${err.message}`
          : "Import failed",
      );
    } finally {
      setImporting(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await gatewayFetch<{ ok: boolean; latencyMs: number; message: string }>(
        `/admin/accounts/${id}/test`,
        { method: "POST" },
      );
      setFeedback(`${res.ok ? "OK" : "FAIL"} (${res.latencyMs}ms): ${res.message}`);
      await loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Test failed");
    } finally {
      setTestingId(null);
    }
  };

  // ponytail: sequential/chunked client fanout avoids Worker subrequest/timeout limits on 2,600+ accounts
  const handleTestAll = async () => {
    if (testingAll) return;
    setTestingAll(true);
    cancelTestAllRef.current = false;
    setFeedback(null);

    try {
      const ids: string[] = [];
      let offset = 0;
      let total = 0;
      do {
        const params = new URLSearchParams({
          provider: "antigravity",
          limit: "200",
          offset: String(offset),
        });
        if (searchQuery.trim()) params.set("q", searchQuery.trim());
        const pageRes = await gatewayFetch<{ accounts: AccountRow[]; total?: number }>(
          `/admin/accounts?${params.toString()}`,
        );
        total = pageRes.total ?? pageRes.accounts.length;
        for (const a of pageRes.accounts) ids.push(a.id);
        offset += pageRes.accounts.length;
        if (pageRes.accounts.length === 0) break;
      } while (ids.length < total);

      if (ids.length === 0) {
        setFeedback("No accounts to test.");
        return;
      }

      let done = 0;
      let passed = 0;
      let failed = 0;
      setTestAllProgress({ done: 0, total: ids.length, passed: 0, failed: 0 });

      const CONCURRENCY = 6;
      for (let i = 0; i < ids.length; i += CONCURRENCY) {
        if (cancelTestAllRef.current) break;
        const batch = ids.slice(i, i + CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((id) =>
            gatewayFetch<{ ok: boolean }>(`/admin/accounts/${id}/test`, { method: "POST" }),
          ),
        );
        for (const r of results) {
          done += 1;
          if (r.status === "fulfilled" && r.value.ok) passed += 1;
          else failed += 1;
        }
        setTestAllProgress({ done, total: ids.length, passed, failed });
      }

      setFeedback(
        `${cancelTestAllRef.current ? "Test All stopped" : "Test All complete"}: ${passed} OK, ${failed} failed (out of ${done}).`,
      );
      await loadData();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Test All failed");
    } finally {
      setTestingAll(false);
    }
  };

  const handleToggleStatus = async (acc: AccountRow) => {
    const nextStatus = acc.status === "active" ? "disabled" : "active";
    await gatewayFetch(`/admin/accounts/${acc.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: nextStatus }),
    });
    await loadData();
  };

  const handleDelete = async (id: string) => {
    await gatewayFetch(`/admin/accounts/${id}`, { method: "DELETE" });
    pushToast("Account deleted", "success");
    await loadData();
  };

  const openEditModal = (acc: AccountRow) => {
    setEditTarget(acc);
    setEditName(acc.name);
    setEditPriority(acc.priority);
    setEditWeight(acc.weight);
  };

  const saveAccountEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      await gatewayFetch(`/admin/accounts/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName.trim() || editTarget.name,
          priority: Math.min(1000, Math.max(0, Number(editPriority) || 0)),
          weight: Math.min(1000, Math.max(1, Number(editWeight) || 1)),
        }),
      });
      setEditTarget(null);
      pushToast("Account updated", "success");
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update account", "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleClearCooldown = async (acc: AccountRow) => {
    try {
      await gatewayFetch(`/admin/accounts/${acc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ clearCooldown: true }),
      });
      pushToast(`Cooldown cleared for ${acc.name}`, "success");
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to clear cooldown", "error");
    }
  };

  const completeAntigravityOAuth = useCallback(
    async (
      codeOrUrl: string,
      flowState: string,
      redirectUri: string,
    ) => {
      setOauthFlow((prev) => (prev ? { ...prev, step: "exchanging", error: undefined } : prev));
      try {
        const res = await gatewayFetch<{
          ok: boolean;
          updated: boolean;
          account: { name: string; projectId: string | null };
        }>("/admin/oauth/antigravity/exchange", {
          method: "POST",
          body: JSON.stringify({
            code: codeOrUrl.trim(),
            state: flowState,
            redirectUri,
          }),
        });
        try {
          oauthPopupRef.current?.close();
        } catch {
          // Ignore popup close errors
        }
        setOauthFlow(null);
        setOauthCallbackInput("");
        setFeedback(
          `Antigravity Google OAuth ${res.updated ? "refreshed" : "connected"}: ${res.account.name}${
            res.account.projectId ? ` (project: ${res.account.projectId})` : ""
          }`,
        );
        setPage(0);
        await loadData();
      } catch (err) {
        setOauthFlow((prev) =>
          prev
            ? {
                ...prev,
                step: "error",
                error: err instanceof Error ? err.message : "OAuth exchange failed",
              }
            : null,
        );
      }
    },
    [loadData],
  );

  const startAntigravityOAuth = async () => {
    setFeedback(null);
    setOauthCallbackInput("");
    oauthHandledRef.current = false;
    try {
      const auth = await gatewayFetch<{
        authUrl: string;
        state: string;
        redirectUri: string;
        mode: "popup" | "loopback_paste";
      }>(`/admin/oauth/antigravity/authorize?origin=${encodeURIComponent(window.location.origin)}`);

      setOauthFlow({ ...auth, step: "waiting" });
      const popup = window.open(
        auth.authUrl,
        "oryx_antigravity_oauth",
        "width=600,height=700,noopener=no",
      );
      oauthPopupRef.current = popup;
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to start Google OAuth");
    }
  };

  useEffect(() => {
    if (!oauthFlow || oauthFlow.mode !== "popup") return;

    const handleCallbackData = (data: {
      code?: string | null;
      state?: string | null;
      error?: string | null;
      errorDescription?: string | null;
    }) => {
      if (oauthHandledRef.current) return;
      if (data.error) {
        oauthHandledRef.current = true;
        setOauthFlow((prev) =>
          prev ? { ...prev, step: "error", error: data.errorDescription || data.error || "OAuth denied" } : prev,
        );
        return;
      }
      if (data.code) {
        oauthHandledRef.current = true;
        void completeAntigravityOAuth(
          data.code,
          data.state || oauthFlow.state,
          oauthFlow.redirectUri,
        );
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === "oauth_callback" && event.data.data) {
        handleCallbackData(event.data.data);
      }
    };
    window.addEventListener("message", onMessage);

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel("oauth_callback");
      channel.onmessage = (event) => {
        if (event.data) handleCallbackData(event.data);
      };
    } catch {
      channel = null;
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === "oauth_callback" && event.newValue) {
        try {
          handleCallbackData(JSON.parse(event.newValue));
          localStorage.removeItem("oauth_callback");
        } catch {
          // Ignore malformed payload
        }
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("storage", onStorage);
      channel?.close();
    };
  }, [oauthFlow, completeAntigravityOAuth]);

  const totalPages = Math.max(1, Math.ceil(totalAccounts / PAGE_SIZE));

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Antigravity Accounts</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Connect Google Antigravity accounts via Quick Connect OAuth or bulk-import a 9Router
            backup JSON.
          </p>
        </div>

        {feedback && (
          <div className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-xs font-mono shadow-[var(--card-shadow)]">
            {feedback}
          </div>
        )}

        {routingInfo && (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs shadow-[var(--card-shadow)]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--pastel-mint)] font-semibold">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Auto Routing: {routingInfo.strategy}
              </span>
              <span className="font-mono text-[var(--text-muted)]">
                rotate every {routingInfo.stickyRoundRobinLimit} req · retries {routingInfo.maxRetries} · cursor #{routingInfo.cursor}
              </span>
              {routingInfo.cooldownAccounts > 0 && (
                <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-mono">
                  {routingInfo.cooldownAccounts} in cooldown
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {routingInfo.strategy !== "round_robin" && (
                <button
                  type="button"
                  onClick={async () => {
                    await gatewayFetch("/admin/settings/routing", {
                      method: "PUT",
                      body: JSON.stringify({
                        strategy: "round_robin",
                        stickyRoundRobinLimit: routingInfo.stickyRoundRobinLimit,
                        maxRetries: routingInfo.maxRetries,
                      }),
                    });
                    setFeedback("Switched routing strategy to Auto Round-Robin.");
                    await loadData();
                  }}
                  className="px-3 py-1.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-medium"
                >
                  Enable Round-Robin
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const res = await gatewayFetch<{ clearedCooldowns: number }>(
                    "/admin/settings/routing/reset",
                    { method: "POST", body: JSON.stringify({ clearCooldowns: true }) },
                  );
                  setFeedback(
                    `Round-robin cursor reset (${res.clearedCooldowns} cooldown cleared).`,
                  );
                  await loadData();
                }}
                className="px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)] font-medium"
              >
                Reset Cursor &amp; Cooldowns
              </button>
            </div>
          </div>
        )}

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold">Quick Connect: Google Antigravity OAuth</div>
              <p className="text-xs text-[var(--text-muted)]">
                Klik tombol login untuk membuka popup Google, lalu token + Project ID otomatis
                dienkripsi ke D1 (seperti di 9Router).
              </p>
            </div>
            <button
              type="button"
              onClick={startAntigravityOAuth}
              disabled={oauthFlow?.step === "exchanging"}
              className="px-4 py-2.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
            >
              {oauthFlow?.step === "exchanging" ? "Connecting..." : "Login with Google (Antigravity)"}
            </button>
          </div>

          {oauthFlow && (
            <div className="p-3.5 sm:p-4 rounded-2xl border border-[var(--border)] bg-[var(--bg)] space-y-2.5 text-xs">
              <div className="flex flex-wrap items-start sm:items-center justify-between gap-2">
                <span className="font-semibold">
                  {oauthFlow.step === "exchanging"
                    ? "Menukar code dengan token Google & mengambil Project ID..."
                    : oauthFlow.mode === "popup"
                      ? "Menunggu otorisasi Google di popup..."
                      : "Popup Google dibuka — setelah login, salin URL callback dari address bar popup:"}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href={oauthFlow.authUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="underline text-[var(--text-muted)] hover:text-[var(--text)]"
                  >
                    Buka ulang popup
                  </a>
                  <button
                    type="button"
                    onClick={() => setOauthFlow(null)}
                    className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)]"
                  >
                    Tutup
                  </button>
                </div>
              </div>

              {oauthFlow.error && (
                <div className="text-[var(--status-err)] font-mono break-words">{oauthFlow.error}</div>
              )}

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={oauthCallbackInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOauthCallbackInput(val);
                    if (val.includes("code=") && !oauthHandledRef.current && oauthFlow.step !== "exchanging") {
                      oauthHandledRef.current = true;
                      void completeAntigravityOAuth(val, oauthFlow.state, oauthFlow.redirectUri);
                    }
                  }}
                  placeholder={
                    oauthFlow.mode === "popup"
                      ? "Opsional: paste URL callback jika popup diblokir browser..."
                      : "Paste URL http://localhost:443/callback?code=... di sini (otomatis terproses)"
                  }
                  className="flex-1 min-w-0 w-full sm:w-auto px-3.5 py-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px]"
                />
                <button
                  type="button"
                  disabled={!oauthCallbackInput.trim() || oauthFlow.step === "exchanging"}
                  onClick={() =>
                    completeAntigravityOAuth(
                      oauthCallbackInput,
                      oauthFlow.state,
                      oauthFlow.redirectUri,
                    )
                  }
                  className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)] disabled:opacity-50 font-medium"
                >
                  Connect
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">Import 9Router Backup (.json)</div>
              <p className="text-xs text-[var(--text-muted)]">
                Reads <span className="font-mono">providerConnections</span> from your 9Router
                export, encrypts tokens with AES-256-GCM, and upserts in batches of{" "}
                {IMPORT_BATCH_SIZE}.
              </p>
            </div>
            <input
              type="file"
              accept=".json,application/json"
              disabled={importing}
              onChange={handleBackupFile}
              className="w-full sm:w-auto max-w-full text-xs file:mr-3 file:px-4 file:py-2 file:rounded-full file:border file:border-[var(--border)] file:bg-[var(--bg)] file:text-[var(--text)] file:text-xs file:font-medium"
            />
          </div>

          {backupPreview && (
            <div className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--bg)] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-mono font-semibold">{backupPreview.fileName}</span> ·{" "}
                  <span>{backupPreview.connections.length.toLocaleString()} accounts detected</span>
                </div>
                <div className="flex flex-wrap gap-2 font-mono text-[11px]">
                  {Object.entries(backupPreview.byProvider).map(([prov, count]) => (
                    <span
                      key={prov}
                      className="px-2.5 py-0.5 rounded-full border border-[var(--border)] bg-[var(--surface)]"
                    >
                      {prov}: {count.toLocaleString()}
                    </span>
                  ))}
                </div>
              </div>

              {importProgress && (
                <div className="space-y-1">
                  <div className="h-2 rounded-full bg-[var(--surface)] overflow-hidden border border-[var(--border)]">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{
                        width: `${Math.round((importProgress.done / importProgress.total) * 100)}%`,
                      }}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-muted)]">
                    {importProgress.done.toLocaleString()} / {importProgress.total.toLocaleString()}{" "}
                    processed · {importProgress.imported.toLocaleString()} imported ·{" "}
                    {importProgress.skipped.toLocaleString()} skipped
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={importing}
                  onClick={handleImportBackup}
                  className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {importing
                    ? "Importing..."
                    : `Import ${backupPreview.connections.length.toLocaleString()} Accounts`}
                </button>
                {!importing && (
                  <button
                    type="button"
                    onClick={() => {
                      setBackupPreview(null);
                      setImportProgress(null);
                    }}
                    className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs hover:bg-[var(--surface-elevated)]"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
          <div className="px-5 py-4 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
            <div className="text-base font-semibold tracking-tight">
              Configured Accounts ({totalAccounts.toLocaleString()})
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={
                  testingAll
                    ? () => {
                        cancelTestAllRef.current = true;
                      }
                    : handleTestAll
                }
                disabled={totalAccounts === 0}
                className="px-3.5 py-1.5 text-xs font-medium rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)] disabled:opacity-40"
              >
                {testingAll && testAllProgress
                  ? `Stop (${testAllProgress.done}/${testAllProgress.total} · ${testAllProgress.passed} OK / ${testAllProgress.failed} Fail)`
                  : `Test All (${totalAccounts.toLocaleString()})`}
              </button>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(0);
                }}
                placeholder="Search account email/name..."
                className="flex-1 sm:flex-none min-w-0 sm:w-56 px-3.5 py-1.5 text-xs rounded-full border border-[var(--border)] bg-[var(--bg)]"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="border-b border-[var(--border)] text-[var(--text-muted)] text-left">
                <tr>
                  <th className="px-5 py-3 font-medium">Name</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium">Priority / Weight</th>
                  <th className="px-5 py-3 font-medium">Requests (Fail)</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {loading && accounts.length === 0 ? (
                  <TableSkeletonRows rows={6} cols={5} />
                ) : accounts.length ? (
                  accounts.map((acc) => {
                    const inCooldown = Boolean(acc.cooldownUntil && acc.cooldownUntil > Date.now());
                    return (
                    <tr key={acc.id} className="hover:bg-[var(--bg)]/60 transition-colors">
                      <td className="px-5 py-3">
                        <div className="font-semibold">{acc.name}</div>
                        {acc.lastErrorMessage && (
                          <div className="text-[11px] text-[var(--status-err)] truncate max-w-xs">
                            {acc.lastErrorMessage}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                            acc.status === "active" && !inCooldown
                              ? "bg-emerald-500/15 text-[var(--status-ok)]"
                              : inCooldown || acc.status === "cooldown"
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : "bg-[var(--bg)] text-[var(--text-muted)]"
                          }`}
                        >
                          {inCooldown ? "cooldown" : acc.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 font-mono">
                        {acc.priority} / {acc.weight}
                      </td>
                      <td className="px-5 py-3 font-mono">
                        {acc.totalRequests} ({acc.failedRequests})
                      </td>
                      <td className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap">
                        {(inCooldown || acc.status === "cooldown" || acc.status === "error") && (
                          <button
                            type="button"
                            onClick={() => void handleClearCooldown(acc)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                            title="Clear cooldown & reactivate"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditModal(acc)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleTest(acc.id)}
                          disabled={testingId === acc.id}
                          className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                        >
                          {testingId === acc.id ? "Testing..." : "Test"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(acc)}
                          className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                        >
                          {acc.status === "active" ? "Disable" : "Enable"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(acc.id)}
                          className="px-3 py-1 rounded-full border border-rose-500/30 text-[var(--status-err)] hover:bg-rose-500/10"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-[var(--text-muted)]">
                      No Antigravity accounts configured yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-[var(--border)] flex items-center justify-between text-xs text-[var(--text-muted)]">
              <span>
                Page {page + 1} of {totalPages}
              </span>
              <div className="space-x-2">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  className="px-3.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page + 1 >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={editTarget !== null}
        onClose={() => {
          if (!savingEdit) setEditTarget(null);
        }}
        className="relative z-50"
      >
        <DialogBackdrop
          transition
          className="fixed inset-0 bg-black/40 backdrop-blur-[2px] transition duration-150 ease-out data-closed:opacity-0"
        />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel
            transition
            className="w-full max-w-md rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-2xl space-y-4 transition duration-150 ease-out data-closed:scale-95 data-closed:opacity-0"
          >
            <DialogTitle className="text-base font-semibold">Edit Account</DialogTitle>
            <form onSubmit={saveAccountEdit} className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-[var(--text-muted)]">Account Name</label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[var(--text-muted)]">Priority (0–1000)</label>
                  <input
                    type="number"
                    min={0}
                    max={1000}
                    value={editPriority}
                    onChange={(e) => setEditPriority(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-muted)]">Weight (1–1000)</label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={editWeight}
                    onChange={(e) => setEditWeight(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {savingEdit ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </DialogPanel>
        </div>
      </Dialog>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}
