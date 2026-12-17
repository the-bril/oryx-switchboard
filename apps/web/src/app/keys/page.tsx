"use client";

import { useEffect, useState } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { Check, CheckCircle2, Copy, KeyRound, Pencil, Trash2, X, XCircle } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { TableSkeletonRows } from "@/components/Skeleton";
import { gatewayFetch } from "@/lib/gateway";

interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  status: string;
  allowedModels: string[] | null;
  allowedProviders: string[] | null;
  rateLimitRpm: number | null;
  usageLimitTokens: number | null;
  totalTokensUsed: number;
  lastUsedAt: number | null;
  createdAt: number;
}

interface ToastItem {
  id: string;
  message: string;
  variant: "success" | "error";
}

export default function ApiKeysPage() {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [rateLimitRpm, setRateLimitRpm] = useState("");
  const [allowedProviders, setAllowedProviders] = useState("");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [editTarget, setEditTarget] = useState<ApiKeyRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editRpm, setEditRpm] = useState("");
  const [editUsageLimit, setEditUsageLimit] = useState("");
  const [editModels, setEditModels] = useState("");
  const [editProviders, setEditProviders] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ApiKeyRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const pushToast = (message: string, variant: "success" | "error" = "success") => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { id, message, variant }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopyCreatedKey = async () => {
    if (!createdKey) return;
    const ok = await copyText(createdKey);
    if (ok) {
      setCopiedKey(true);
      pushToast("API key copied to clipboard", "success");
      setTimeout(() => setCopiedKey(false), 1800);
    } else {
      pushToast("Failed to copy API key", "error");
    }
  };

  const loadKeys = async () => {
    setLoading(true);
    try {
      const res = await gatewayFetch<{ apiKeys: ApiKeyRow[] }>("/admin/api-keys");
      setKeys(res.apiKeys);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadKeys().catch((err) => setError(err.message));
  }, []);

  const openEditModal = (k: ApiKeyRow) => {
    setEditTarget(k);
    setEditName(k.name);
    setEditRpm(k.rateLimitRpm ? String(k.rateLimitRpm) : "");
    setEditUsageLimit(k.usageLimitTokens ? String(k.usageLimitTokens) : "");
    setEditModels(k.allowedModels?.join(", ") ?? "");
    setEditProviders(k.allowedProviders?.join(", ") ?? "");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setSavingEdit(true);
    try {
      const modelsList = editModels
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const providersList = editProviders
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await gatewayFetch(`/admin/api-keys/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName.trim() || editTarget.name,
          rateLimitRpm: editRpm.trim() ? Number(editRpm) : null,
          usageLimitTokens: editUsageLimit.trim() ? Number(editUsageLimit) : null,
          allowedModels: modelsList.length > 0 ? modelsList : null,
          allowedProviders: providersList.length > 0 ? providersList : null,
        }),
      });
      setEditTarget(null);
      await loadKeys();
      pushToast("API key updated", "success");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to update API key", "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreatedKey(null);
    setCopiedKey(false);
    try {
      const providers = allowedProviders
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await gatewayFetch<{ plaintextKey: string }>("/admin/api-keys", {
        method: "POST",
        body: JSON.stringify({
          name,
          ...(rateLimitRpm ? { rateLimitRpm: Number(rateLimitRpm) } : {}),
          ...(providers.length > 0 ? { allowedProviders: providers } : {}),
        }),
      });
      setCreatedKey(res.plaintextKey);
      setName("");
      setRateLimitRpm("");
      setAllowedProviders("");
      await loadKeys();
      pushToast("API key created", "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create API key";
      setError(msg);
      pushToast(msg, "error");
    }
  };

  const handleRevoke = async (k: ApiKeyRow) => {
    try {
      await gatewayFetch(`/admin/api-keys/${k.id}/revoke`, { method: "POST" });
      await loadKeys();
      pushToast(`API key "${k.name}" revoked`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to revoke API key";
      setError(msg);
      pushToast(msg, "error");
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await gatewayFetch(`/admin/api-keys/${deleteTarget.id}`, { method: "DELETE" });
      const deletedName = deleteTarget.name;
      setDeleteTarget(null);
      await loadKeys();
      pushToast(`API key "${deletedName}" deleted`, "success");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to delete API key";
      setError(msg);
      pushToast(msg, "error");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">API Keys</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Issue hashed internal keys for Claude Code, Antigravity, Cursor, Codex, and OpenCode.
          </p>
        </div>

        {error && (
          <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        {createdKey && (
          <div className="p-5 rounded-3xl border border-emerald-500/30 bg-[var(--pastel-mint)] space-y-2 shadow-[var(--card-shadow)]">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--status-ok)] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                API Key Created — copy now (only shown once)
              </div>
              <button
                type="button"
                onClick={() => setCreatedKey(null)}
                aria-label="Dismiss created key"
                className="p-1 rounded-full text-[var(--status-ok)]/70 hover:text-[var(--status-ok)] hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div
              role="button"
              tabIndex={0}
              onClick={() => void handleCopyCreatedKey()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  void handleCopyCreatedKey();
                }
              }}
              title="Click to copy API key"
              className="group relative flex items-center justify-between gap-3 p-3 pr-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] hover:border-emerald-500/50 cursor-pointer transition-colors"
            >
              <code className="font-mono text-xs break-all select-all">{createdKey}</code>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleCopyCreatedKey();
                }}
                aria-label="Copy API key"
                title={copiedKey ? "Copied!" : "Copy API key"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-8 h-8 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--text-muted)] hover:text-[var(--text)] hover:border-[var(--text-muted)]/40 transition-colors"
              >
                {copiedKey ? (
                  <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        )}

        <form
          onSubmit={handleCreate}
          className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 grid sm:grid-cols-4 gap-3 items-end shadow-[var(--card-shadow)]"
        >
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Key Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Claude Code Workstation"
              className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">RPM Limit (optional)</label>
            <input
              type="number"
              min={1}
              value={rateLimitRpm}
              onChange={(e) => setRateLimitRpm(e.target.value)}
              placeholder="60"
              className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">
              Allowed Providers (comma-sep)
            </label>
            <input
              type="text"
              value={allowedProviders}
              onChange={(e) => setAllowedProviders(e.target.value)}
              placeholder="all"
              className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2.5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold hover:opacity-90"
          >
            Create API Key
          </button>
        </form>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl overflow-hidden shadow-[var(--card-shadow)]">
          <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="border-b border-[var(--border)] text-[var(--text-muted)] text-left">
              <tr>
                <th className="px-5 py-3 font-medium">Name</th>
                <th className="px-5 py-3 font-medium">Prefix</th>
                <th className="px-5 py-3 font-medium">Status</th>
                <th className="px-5 py-3 font-medium">RPM</th>
                <th className="px-5 py-3 font-medium">Tokens Used</th>
                <th className="px-5 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading && keys.length === 0 ? (
                <TableSkeletonRows rows={5} cols={6} />
              ) : keys.length ? (
                keys.map((k) => (
                  <tr key={k.id} className="hover:bg-[var(--bg)]/60 transition-colors">
                    <td className="px-5 py-3">
                      <div className="font-semibold">{k.name}</div>
                      {(k.allowedModels?.length || k.usageLimitTokens) && (
                        <div className="text-[11px] text-[var(--text-muted)] font-mono mt-0.5">
                          {k.usageLimitTokens ? `cap ${k.usageLimitTokens.toLocaleString()} tok` : ""}
                          {k.usageLimitTokens && k.allowedModels?.length ? " · " : ""}
                          {k.allowedModels?.length ? `${k.allowedModels.length} model(s)` : ""}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3 font-mono text-[var(--text-muted)]">
                      {k.keyPrefix}...
                    </td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                          k.status === "active"
                            ? "bg-emerald-500/15 text-[var(--status-ok)]"
                            : "bg-[var(--bg)] text-[var(--text-muted)]"
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-mono">{k.rateLimitRpm ?? "∞"}</td>
                    <td className="px-5 py-3 font-mono">{k.totalTokensUsed.toLocaleString()}</td>
                    <td className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEditModal(k)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                      {k.status === "active" && (
                        <button
                          type="button"
                          onClick={() => void handleRevoke(k)}
                          className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                        >
                          Revoke
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(k)}
                        className="px-3 py-1 rounded-full border border-rose-500/30 text-[var(--status-err)] hover:bg-rose-500/10"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-[var(--text-muted)]">
                    No API keys created yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        </div>
      </div>

      {/* Edit API Key Dialog */}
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
            <DialogTitle className="text-base font-semibold">Edit API Key</DialogTitle>
            <form onSubmit={handleSaveEdit} className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-[var(--text-muted)]">Key Name</label>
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
                  <label className="text-[var(--text-muted)]">RPM Limit (blank = unlimited)</label>
                  <input
                    type="number"
                    min={1}
                    value={editRpm}
                    onChange={(e) => setEditRpm(e.target.value)}
                    placeholder="∞"
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-muted)]">Token Budget (blank = unlimited)</label>
                  <input
                    type="number"
                    min={1}
                    value={editUsageLimit}
                    onChange={(e) => setEditUsageLimit(e.target.value)}
                    placeholder="∞"
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[var(--text-muted)]">Allowed Models (comma-sep, blank = all)</label>
                <input
                  type="text"
                  value={editModels}
                  onChange={(e) => setEditModels(e.target.value)}
                  placeholder="antigravity/gemini-2.5-pro, coding-auto"
                  className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[var(--text-muted)]">Allowed Providers (comma-sep)</label>
                <input
                  type="text"
                  value={editProviders}
                  onChange={(e) => setEditProviders(e.target.value)}
                  placeholder="antigravity"
                  className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                />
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

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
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
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-rose-500/15 text-[var(--status-err)] flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <DialogTitle className="text-base font-semibold">Delete API Key</DialogTitle>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  Are you sure you want to delete{" "}
                  <span className="font-semibold text-[var(--text)]">{deleteTarget?.name}</span> (
                  <span className="font-mono">{deleteTarget?.keyPrefix}...</span>)? Any client using
                  this key will immediately lose access. This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium hover:bg-[var(--surface-elevated)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="px-4 py-2 rounded-full bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Delete Key"}
              </button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>

      {/* Bottom-right Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:bottom-5 z-50 flex flex-col gap-2 sm:max-w-sm pointer-events-none"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto flex items-center gap-2.5 px-4 py-3 rounded-2xl border shadow-xl text-xs font-medium bg-[var(--surface)] ${
                t.variant === "error"
                  ? "border-rose-500/40 text-[var(--status-err)]"
                  : "border-emerald-500/40 text-[var(--status-ok)]"
              }`}
            >
              {t.variant === "error" ? (
                <XCircle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span className="text-[var(--text)] flex-1">{t.message}</span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="Dismiss notification"
                className="p-0.5 rounded-full text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </DashboardShell>
  );
}
