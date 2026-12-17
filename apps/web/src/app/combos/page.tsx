"use client";

import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { Switch } from "@headlessui/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Layers,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { CardGridSkeleton } from "@/components/Skeleton";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { gatewayFetch } from "@/lib/gateway";

interface ComboMember {
  model: string;
  weight?: number;
}

interface ComboRow {
  id: string;
  name: string;
  slug: string;
  routingStrategy: "fallback" | "round_robin" | "priority";
  members: ComboMember[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

interface ModelItem {
  id: string;
  providerId: string;
  displayName: string;
}

const STRATEGY_OPTIONS = [
  { value: "fallback", label: "Fallback (try in order)" },
  { value: "round_robin", label: "Round Robin (rotate across members)" },
  { value: "priority", label: "Priority (fill-first)" },
];

export default function CombosPage() {
  const [combos, setCombos] = useState<ComboRow[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [routingStrategy, setRoutingStrategy] = useState<"fallback" | "round_robin" | "priority">(
    "fallback",
  );
  const [members, setMembers] = useState<string[]>([]);
  const [customModel, setCustomModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ComboRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { toasts, pushToast, dismissToast } = useToast();

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, mRes] = await Promise.all([
        gatewayFetch<{ combos: ComboRow[] }>("/admin/combos"),
        gatewayFetch<{ models: ModelItem[] }>("/admin/models").catch(() => ({ models: [] })),
      ]);
      setCombos(cRes.combos);
      const modelIds = mRes.models.map((m) => `${m.providerId}/${m.id}`);
      setModels(modelIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load combos");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCreateModal = () => {
    setEditingId(null);
    setName("");
    setSlug("");
    setRoutingStrategy("fallback");
    setMembers(models.slice(0, 2));
    setCustomModel("");
    setModalOpen(true);
  };

  const openEditModal = (c: ComboRow) => {
    setEditingId(c.id);
    setName(c.name);
    setSlug(c.slug);
    setRoutingStrategy(c.routingStrategy);
    setMembers(c.members.map((m) => m.model));
    setCustomModel("");
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedSlug = slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.\-/]+/g, "-");
    if (!name.trim() || !cleanedSlug || members.length === 0) {
      pushToast("Provide name, slug, and at least 1 model", "error");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        slug: cleanedSlug,
        routingStrategy,
        members: members.map((model) => ({ model, weight: 1 })),
        enabled: true,
      };
      if (editingId) {
        await gatewayFetch(`/admin/combos/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        pushToast(`Combo "${payload.slug}" updated`, "success");
      } else {
        await gatewayFetch("/admin/combos", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        pushToast(`Combo "${payload.slug}" created`, "success");
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to save combo", "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (c: ComboRow) => {
    try {
      await gatewayFetch(`/admin/combos/${c.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !c.enabled }),
      });
      setCombos((prev) => prev.map((x) => (x.id === c.id ? { ...x, enabled: !c.enabled } : x)));
      pushToast(`Combo "${c.slug}" ${!c.enabled ? "enabled" : "disabled"}`, "success");
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to toggle combo", "error");
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await gatewayFetch(`/admin/combos/${deleteTarget.id}`, { method: "DELETE" });
      pushToast(`Combo "${deleteTarget.slug}" deleted`, "success");
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : "Failed to delete combo", "error");
    } finally {
      setDeleting(false);
    }
  };

  const moveMember = (index: number, delta: -1 | 1) => {
    const next = [...members];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setMembers(next);
  };

  const addMember = (modelId: string) => {
    const clean = modelId.trim();
    if (!clean || members.includes(clean)) return;
    setMembers((prev) => [...prev, clean]);
  };

  const handleCopySlug = async (comboSlug: string) => {
    const ok = await copyToClipboard(comboSlug);
    if (ok) {
      setCopiedSlug(comboSlug);
      pushToast(`Copied model slug "${comboSlug}"`, "success");
      setTimeout(() => setCopiedSlug((prev) => (prev === comboSlug ? null : prev)), 1500);
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Model Combos</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Virtual model aliases with automatic multi-model fallback and round-robin rotation.
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="h-9 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:opacity-90"
          >
            <Plus className="w-3.5 h-3.5" />
            New Combo
          </button>
        </div>

        {error && (
          <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        {loading && combos.length === 0 ? (
          <CardGridSkeleton count={4} height="h-44" />
        ) : combos.length === 0 ? (
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-10 text-center space-y-3 shadow-[var(--card-shadow)]">
            <div className="w-11 h-11 rounded-2xl bg-[var(--pastel-lavender)] mx-auto flex items-center justify-center">
              <Layers className="w-5 h-5" />
            </div>
            <div className="text-sm font-semibold">No combos configured yet</div>
            <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto">
              Create a virtual combo model such as <code className="font-mono">coding-auto</code>{" "}
              that routes across Gemini, Hydrogen, and Claude fallback tiers automatically.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold"
            >
              Create First Combo
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {combos.map((c) => (
              <div
                key={c.id}
                className={`border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-4 shadow-[var(--card-shadow)] transition-opacity ${
                  !c.enabled ? "opacity-65" : ""
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold truncate">{c.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-mint)] text-[10px] font-semibold font-mono">
                        {c.routingStrategy}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopySlug(c.slug)}
                      className="mt-1 inline-flex items-center gap-1.5 text-xs font-mono text-[var(--text-muted)] hover:text-[var(--text)]"
                      title="Click to copy combo model ID"
                    >
                      <span>model: {c.slug}</span>
                      {copiedSlug === c.slug ? (
                        <Check className="w-3 h-3 text-[var(--status-ok)]" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Switch
                      checked={c.enabled}
                      onChange={() => void toggleEnabled(c)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border border-transparent transition-colors ${
                        c.enabled ? "bg-emerald-500" : "bg-[var(--border)]"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform mt-0.25 ${
                          c.enabled ? "translate-x-4" : "translate-x-0.5"
                        }`}
                      />
                    </Switch>
                    <button
                      type="button"
                      onClick={() => openEditModal(c)}
                      className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center hover:bg-[var(--surface-elevated)]"
                      title="Edit combo"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(c)}
                      className="h-8 w-8 rounded-full border border-rose-500/30 text-[var(--status-err)] flex items-center justify-center hover:bg-rose-500/10"
                      title="Delete combo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {c.members.map((m, idx) => (
                    <div
                      key={`${m.model}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-[var(--bg)] border border-[var(--border)] text-xs font-mono"
                    >
                      <span className="truncate">
                        <span className="text-[var(--text-muted)] mr-2">#{idx + 1}</span>
                        {m.model}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create / Edit Combo Dialog */}
      <Dialog
        open={modalOpen}
        onClose={() => {
          if (!saving) setModalOpen(false);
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
            className="w-full max-w-lg rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-2xl space-y-4 transition duration-150 ease-out data-closed:scale-95 data-closed:opacity-0 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <DialogTitle className="text-base font-semibold">
                {editingId ? "Edit Combo" : "Create Model Combo"}
              </DialogTitle>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--bg)] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[var(--text-muted)]">Display Name</label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setName(val);
                      if (!editingId) {
                        setSlug(
                          val
                            .toLowerCase()
                            .trim()
                            .replace(/[^a-z0-9]+/g, "-")
                            .replace(/^-|-$/g, ""),
                        );
                      }
                    }}
                    placeholder="Coding Auto"
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--text-muted)]">Model Slug</label>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="coding-auto"
                    className="w-full px-3.5 py-2 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[var(--text-muted)]">Routing Strategy</label>
                <SelectMenu
                  value={routingStrategy}
                  onChange={(v) =>
                    setRoutingStrategy(v as "fallback" | "round_robin" | "priority")
                  }
                  options={STRATEGY_OPTIONS}
                  buttonClassName="w-full h-9 px-3.5 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[var(--text-muted)] block">
                  Member Models ({members.length})
                </label>

                {models.length > 0 && (
                  <SelectMenu
                    value=""
                    placeholder="+ Add model from catalog..."
                    mono
                    onChange={(val) => addMember(val)}
                    options={models
                      .filter((m) => !members.includes(m))
                      .map((m) => ({ value: m, label: m }))}
                    buttonClassName="w-full h-9 px-3.5 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
                  />
                )}

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    placeholder="Or type model ID (e.g. antigravity/gemini-2.5-pro)"
                    className="flex-1 px-3.5 py-2 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      addMember(customModel);
                      setCustomModel("");
                    }}
                    className="px-3.5 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)] font-medium"
                  >
                    Add
                  </button>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {members.map((m, idx) => (
                    <div
                      key={`${m}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-[var(--bg)] border border-[var(--border)] font-mono"
                    >
                      <span className="truncate">
                        <span className="text-[var(--text-muted)] mr-2">#{idx + 1}</span>
                        {m}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveMember(idx, -1)}
                          className="p-1 rounded-full hover:bg-[var(--surface)] disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === members.length - 1}
                          onClick={() => moveMember(idx, 1)}
                          className="p-1 rounded-full hover:bg-[var(--surface)] disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setMembers((prev) => prev.filter((_, i) => i !== idx))}
                          className="p-1 rounded-full text-[var(--status-err)] hover:bg-rose-500/10"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? "Saving..." : editingId ? "Save Combo" : "Create Combo"}
                </button>
              </div>
            </form>
          </DialogPanel>
        </div>
      </Dialog>

      {/* Delete Combo Dialog */}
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
            <DialogTitle className="text-base font-semibold">Delete Combo</DialogTitle>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Delete combo <span className="font-semibold text-[var(--text)]">{deleteTarget?.name}</span>{" "}
              (<code className="font-mono">{deleteTarget?.slug}</code>)? Clients referencing this
              combo slug will no longer resolve.
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete()}
                className="px-4 py-2 rounded-full bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}
