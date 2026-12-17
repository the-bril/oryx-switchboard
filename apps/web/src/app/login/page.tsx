"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { OryxLogo } from "@/components/OryxLogo";
import { getDisplayGatewayUrl, gatewayFetch, setSessionToken } from "@/lib/gateway";

export default function LoginPage() {
  const router = useRouter();
  const [initialized, setInitialized] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [gatewayDisplayUrl, setGatewayDisplayUrl] = useState("");

  useEffect(() => {
    setGatewayDisplayUrl(getDisplayGatewayUrl());
    gatewayFetch<{ initialized: boolean }>("/auth/status")
      .then((res) => setInitialized(res.initialized))
      .catch((err) => {
        setError(`Unable to reach Gateway (${getDisplayGatewayUrl()}): ${err.message}`);
        setInitialized(true);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = initialized ? "/auth/login" : "/auth/setup";
      const payload = initialized ? { email, password } : { email, name, password };
      const res = await gatewayFetch<{ token: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSessionToken(res.token);
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-sm border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-7 space-y-5 shadow-[var(--card-shadow)]">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5 text-xs font-semibold text-[var(--text-muted)]">
            <OryxLogo className="h-7 w-7 shrink-0" />
            ORYX ROUTER
          </div>
          <h1 className="text-xl font-bold tracking-tight">
            {initialized === false ? "Initialize Admin Account" : "Sign in to Gateway"}
          </h1>
          <p className="text-xs text-[var(--text-muted)]">
            {initialized === false
              ? "No admin user found. Create the initial operator account."
              : "Authenticate to manage providers, API keys, and routing."}
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {initialized === false && (
            <div className="space-y-1">
              <label className="text-xs text-[var(--text-muted)]">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Operator"
                className="w-full px-4 py-2.5 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@oryx.local"
              className="w-full px-4 py-2.5 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs text-[var(--text-muted)]">Password</label>
            <input
              type="password"
              required
              minLength={initialized === false ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-4 py-2.5 text-sm rounded-2xl border border-[var(--border)] bg-[var(--bg)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <button
            type="submit"
            disabled={loading || initialized === null}
            className="w-full py-2.5 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {loading
              ? "Authenticating..."
              : initialized === false
                ? "Create Admin & Continue"
                : "Sign in"}
          </button>
        </form>

        <div className="text-[11px] font-mono text-[var(--text-muted)] border-t border-[var(--border)] pt-3 break-all">
          Gateway: {gatewayDisplayUrl || "same-origin"}
        </div>
      </div>
    </div>
  );
}
