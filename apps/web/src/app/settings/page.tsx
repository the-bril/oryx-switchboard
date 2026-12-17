"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, RefreshCw, RotateCcw, Save } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { Skeleton } from "@/components/Skeleton";
import { getDisplayGatewayUrl, gatewayFetch } from "@/lib/gateway";

interface RoutingConfigResponse {
  settings: {
    strategy: string;
    stickyRoundRobinLimit: number;
    maxRetries: number;
  };
  state: {
    cursor: number;
    stickyAccountId: string | null;
    stickyAccountName: string | null;
    consecutiveCount: number;
  };
  stats: {
    totalAccounts: number;
    activeAccounts: number;
    cooldownAccounts: number;
  };
}

const STRATEGY_OPTIONS = [
  { value: "round_robin", label: "Auto Round-Robin (Least Recently Used + Cursor)" },
  { value: "weighted_round_robin", label: "Weighted Round-Robin" },
  { value: "least_used", label: "Least Used (Lowest Total Requests)" },
  { value: "priority", label: "Priority (Fill-first)" },
  { value: "random", label: "Random" },
];

export default function SettingsPage() {
  const [strategy, setStrategy] = useState("round_robin");
  const [stickyLimit, setStickyLimit] = useState(1);
  const [maxRetries, setMaxRetries] = useState(8);
  const [stateInfo, setStateInfo] = useState<RoutingConfigResponse["state"] | null>(null);
  const [stats, setStats] = useState<RoutingConfigResponse["stats"] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [gatewayDisplayUrl, setGatewayDisplayUrl] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: "ok" | "err"; message: string } | null>(null);

  useEffect(() => {
    setGatewayDisplayUrl(getDisplayGatewayUrl());
  }, []);

  const loadRouting = useCallback(async () => {
    setLoading(true);
    try {
      const res = await gatewayFetch<RoutingConfigResponse>("/admin/settings/routing");
      setStrategy(res.settings.strategy);
      setStickyLimit(res.settings.stickyRoundRobinLimit);
      setMaxRetries(res.settings.maxRetries);
      setStateInfo(res.state);
      setStats(res.stats);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to load routing settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRouting();
  }, [loadRouting]);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await gatewayFetch<{ ok: boolean; settings: RoutingConfigResponse["settings"] }>(
        "/admin/settings/routing",
        {
          method: "PUT",
          body: JSON.stringify({
            strategy,
            stickyRoundRobinLimit: Math.min(20, Math.max(1, Number(stickyLimit) || 1)),
            maxRetries: Math.min(25, Math.max(1, Number(maxRetries) || 8)),
          }),
        },
      );
      setStrategy(res.settings.strategy);
      setStickyLimit(res.settings.stickyRoundRobinLimit);
      setMaxRetries(res.settings.maxRetries);
      setFeedback("Routing settings saved.");
      await loadRouting();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save routing settings");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async (clearCooldowns: boolean) => {
    setResetting(true);
    setFeedback(null);
    try {
      const res = await gatewayFetch<{ ok: boolean; clearedCooldowns: number }>(
        "/admin/settings/routing/reset",
        {
          method: "POST",
          body: JSON.stringify({ clearCooldowns }),
        },
      );
      setFeedback(
        clearCooldowns
          ? `Round-robin cursor reset & ${res.clearedCooldowns} cooldown(s) cleared.`
          : "Round-robin cursor reset.",
      );
      await loadRouting();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Reset failed");
    } finally {
      setResetting(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordFeedback(null);
    if (newPassword.length < 8) {
      setPasswordFeedback({ type: "err", message: "New password must be at least 8 characters." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordFeedback({ type: "err", message: "Password confirmation does not match." });
      return;
    }
    setChangingPassword(true);
    try {
      await gatewayFetch<{ ok: boolean }>("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFeedback({ type: "ok", message: "Password updated successfully." });
    } catch (err) {
      setPasswordFeedback({
        type: "err",
        message: err instanceof Error ? err.message : "Failed to update password",
      });
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Settings</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Auto round-robin routing, failover configuration, and coding-agent client setup.
          </p>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-4 text-xs shadow-[var(--card-shadow)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-sm">Routing &amp; Auto Round-Robin</div>
              <p className="text-[var(--text-muted)] mt-0.5">
                Controls how requests rotate across active Antigravity accounts and fail over on errors.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadRouting()}
              disabled={loading}
              className="h-8 px-3 rounded-full border border-[var(--border)] bg-[var(--bg)] flex items-center gap-1.5 hover:bg-[var(--surface-elevated)]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          {feedback && (
            <div className="p-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono">
              {feedback}
            </div>
          )}

          {loading && !stats ? (
            <div className="space-y-4" aria-hidden="true">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Skeleton className="h-16 rounded-2xl" />
                <Skeleton className="h-16 rounded-2xl" />
                <Skeleton className="h-16 rounded-2xl" />
              </div>
              <div className="flex gap-2">
                <Skeleton className="h-7 w-24 rounded-full" />
                <Skeleton className="h-7 w-28 rounded-full" />
                <Skeleton className="h-7 w-20 rounded-full" />
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="block font-medium text-[var(--text-muted)]">Routing Strategy</label>
                  <SelectMenu
                    value={strategy}
                    onChange={setStrategy}
                    options={STRATEGY_OPTIONS}
                    buttonClassName="w-full h-9 px-3.5 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block font-medium text-[var(--text-muted)]">
                    Sticky Requests per Account
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={stickyLimit}
                    onChange={(e) => setStickyLimit(Number(e.target.value) || 1)}
                    className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                  <p className="text-[11px] text-[var(--text-muted)]">
                    1 = rotate every request; 3 = reuse same account 3x (prompt cache) before rotating.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block font-medium text-[var(--text-muted)]">
                    Max Failover Retries
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(Number(e.target.value) || 8)}
                    className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
                  />
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Accounts to try on 429 / 503 / 401 before returning an error.
                  </p>
                </div>
              </div>

              {stats && stateInfo && (
                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-mono">
                  <span className="px-3 py-1 rounded-full bg-[var(--pastel-mint)] font-semibold">
                    {stats.activeAccounts.toLocaleString()} active
                  </span>
                  <span className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)]">
                    {stats.cooldownAccounts.toLocaleString()} in cooldown
                  </span>
                  <span className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)]">
                    cursor: {stateInfo.cursor}
                  </span>
                  {stateInfo.stickyAccountId && (
                    <span className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)]">
                      sticky: {stateInfo.stickyAccountName || stateInfo.stickyAccountId.slice(0, 8)} (
                      {stateInfo.consecutiveCount}/{stickyLimit})
                    </span>
                  )}
                </div>
              )}
            </>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving}
              className="h-9 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Saving..." : "Save Routing Settings"}
            </button>
            <button
              type="button"
              onClick={() => void handleReset(false)}
              disabled={resetting}
              className="h-9 px-4 rounded-full border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--surface-elevated)] font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Cursor
            </button>
            <button
              type="button"
              onClick={() => void handleReset(true)}
              disabled={resetting}
              className="h-9 px-4 rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              Clear All Cooldowns &amp; Reset
            </button>
          </div>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 text-xs shadow-[var(--card-shadow)]">
          <div className="font-semibold text-sm">Connected Gateway</div>
          <div className="font-mono px-3.5 py-2.5 rounded-2xl bg-[var(--bg)] border border-[var(--border)] break-all">
            {gatewayDisplayUrl}
          </div>
          <p className="text-[var(--text-muted)]">
            Monolith deployment: Frontend &amp; Backend run together on Cloudflare Workers + D1 + Durable Objects + KV
            + R2 + Queues.
          </p>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 text-xs shadow-[var(--card-shadow)]">
          <div className="font-semibold text-sm">Coding Agent Quick Configuration</div>
          <pre className="p-4 rounded-2xl bg-[var(--bg)] border border-[var(--border)] font-mono overflow-x-auto">
{`# Claude Code
export ANTHROPIC_BASE_URL="${gatewayDisplayUrl}"
export ANTHROPIC_API_KEY="oryx_sk_your_key"

# OpenCode / Cursor / Cline / Codex (OpenAI-compatible)
export OPENAI_BASE_URL="${gatewayDisplayUrl}/v1"
export OPENAI_API_KEY="oryx_sk_your_key"`}
          </pre>
        </div>

        <form
          onSubmit={handleChangePassword}
          className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-4 text-xs shadow-[var(--card-shadow)]"
        >
          <div>
            <div className="font-semibold text-sm flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[var(--text-muted)]" />
              Account Security
            </div>
            <p className="text-[var(--text-muted)] mt-0.5">
              Update the operator password used to sign in to this dashboard.
            </p>
          </div>

          {passwordFeedback && (
            <div
              className={`px-3.5 py-2.5 rounded-2xl border text-xs ${
                passwordFeedback.type === "ok"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-[var(--status-ok)]"
                  : "border-rose-500/30 bg-rose-500/10 text-[var(--status-err)]"
              }`}
            >
              {passwordFeedback.message}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label className="text-[var(--text-muted)] font-medium">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[var(--text-muted)] font-medium">New Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min. 8 characters"
                className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[var(--text-muted)] font-medium">Confirm New Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Repeat new password"
                className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div className="pt-1">
            <button
              type="submit"
              disabled={changingPassword}
              className="h-9 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 disabled:opacity-50"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {changingPassword ? "Updating..." : "Update Password"}
            </button>
          </div>
        </form>
      </div>
    </DashboardShell>
  );
}
