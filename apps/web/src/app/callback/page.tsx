"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

function CallbackContent() {
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<"processing" | "success" | "manual">("processing");

  useEffect(() => {
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const error = searchParams.get("error");
    const errorDescription = searchParams.get("error_description");

    const payload = {
      code,
      state,
      error,
      errorDescription,
      fullUrl: window.location.href,
      timestamp: Date.now(),
    };

    if (window.opener) {
      try {
        window.opener.postMessage({ type: "oauth_callback", data: payload }, window.location.origin);
      } catch {
        // Ignore cross-origin opener failure
      }
    }

    try {
      const channel = new BroadcastChannel("oauth_callback");
      channel.postMessage(payload);
      channel.close();
    } catch {
      // BroadcastChannel unavailable
    }

    try {
      localStorage.setItem("oauth_callback", JSON.stringify(payload));
    } catch {
      // localStorage unavailable
    }

    if (!(code || error)) {
      setStatus("manual");
      return;
    }

    setStatus("success");
    const timer = window.setTimeout(() => {
      window.close();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [searchParams]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--text)] p-6">
      <div className="max-w-md w-full border border-[var(--border)] bg-[var(--surface)] rounded-lg p-6 text-center space-y-3">
        {status === "processing" && (
          <>
            <h1 className="text-base font-semibold">Completing Google OAuth...</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Mengirim otorisasi ke dashboard ORYX ROUTER.
            </p>
          </>
        )}
        {status === "success" && (
          <>
            <h1 className="text-base font-semibold text-emerald-400">Authorization Successful</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Jendela ini akan tertutup otomatis. Anda boleh menutup tab ini jika belum tertutup.
            </p>
          </>
        )}
        {status === "manual" && (
          <>
            <h1 className="text-base font-semibold">Copy Callback URL</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Salin URL lengkap di address bar lalu tempel di halaman Providers.
            </p>
            <code className="block p-2 rounded border border-[var(--border)] bg-[var(--bg)] text-[11px] break-all text-left">
              {typeof window !== "undefined" ? window.location.href : ""}
            </code>
          </>
        )}
      </div>
    </div>
  );
}

export default function OAuthCallbackPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--text)] text-xs">
          Processing OAuth callback...
        </div>
      }
    >
      <CallbackContent />
    </Suspense>
  );
}
