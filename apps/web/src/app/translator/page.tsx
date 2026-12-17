"use client";

import { ArrowLeftRight, Check, Copy, Play } from "lucide-react";
import { useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { Skeleton } from "@/components/Skeleton";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { gatewayFetch } from "@/lib/gateway";

const SAMPLE_OPENAI = JSON.stringify(
  {
    model: "antigravity/gemini-2.5-pro",
    stream: true,
    reasoning_effort: "medium",
    messages: [
      { role: "system", content: "You are a concise coding assistant." },
      { role: "user", content: "Explain how exponential backoff works." },
    ],
  },
  null,
  2,
);

const SAMPLE_ANTHROPIC = JSON.stringify(
  {
    model: "antigravity/claude-sonnet-4-5",
    max_tokens: 1024,
    stream: true,
    system: "You are a concise coding assistant.",
    messages: [{ role: "user", content: "Explain how exponential backoff works." }],
  },
  null,
  2,
);

export default function TranslatorPage() {
  const [sourceFormat, setSourceFormat] = useState<"openai" | "anthropic">("anthropic");
  const [targetFormat, setTargetFormat] = useState<"openai" | "anthropic" | "gemini">("gemini");
  const [targetModel, setTargetModel] = useState("antigravity/gemini-2.5-pro");
  const [inputJson, setInputJson] = useState(SAMPLE_ANTHROPIC);
  const [result, setResult] = useState<{
    resolvedModel: string;
    canonical: unknown;
    targetPayload: unknown;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { toasts, pushToast, dismissToast } = useToast();

  const handleTranslate = async () => {
    setError(null);
    let parsedBody: Record<string, unknown>;
    try {
      parsedBody = JSON.parse(inputJson) as Record<string, unknown>;
    } catch {
      setError("Input JSON is invalid");
      return;
    }

    setLoading(true);
    try {
      const res = await gatewayFetch<{
        resolvedModel: string;
        canonical: unknown;
        targetPayload: unknown;
      }>("/admin/translator/preview", {
        method: "POST",
        body: JSON.stringify({
          sourceFormat,
          targetFormat,
          targetModel: targetModel.trim() || undefined,
          body: parsedBody,
        }),
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Translation failed");
    } finally {
      setLoading(false);
    }
  };

  const formattedOutput = result ? JSON.stringify(result.targetPayload, null, 2) : "";

  const handleCopyOutput = async () => {
    if (!formattedOutput) return;
    const ok = await copyToClipboard(formattedOutput);
    if (ok) {
      setCopied(true);
      pushToast("Translated payload copied", "success");
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Payload Translator</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Inspect how Oryx Router translates OpenAI and Anthropic requests into upstream
            Antigravity/Gemini payloads.
          </p>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end gap-3 shadow-[var(--card-shadow)] text-xs">
          <div className="space-y-1 min-w-0 sm:min-w-[160px]">
            <label className="text-[var(--text-muted)]">Source Format</label>
            <SelectMenu
              value={sourceFormat}
              onChange={(v) => {
                const next = v as "openai" | "anthropic";
                setSourceFormat(next);
                setInputJson(next === "openai" ? SAMPLE_OPENAI : SAMPLE_ANTHROPIC);
              }}
              options={[
                { value: "anthropic", label: "Anthropic (/v1/messages)" },
                { value: "openai", label: "OpenAI (/v1/chat/completions)" },
              ]}
              buttonClassName="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
            />
          </div>

          <div className="hidden lg:block pb-2 text-[var(--text-muted)]">
            <ArrowLeftRight className="w-4 h-4" />
          </div>

          <div className="space-y-1 min-w-0 sm:min-w-[160px]">
            <label className="text-[var(--text-muted)]">Target Format</label>
            <SelectMenu
              value={targetFormat}
              onChange={(v) => setTargetFormat(v as "openai" | "anthropic" | "gemini")}
              options={[
                { value: "gemini", label: "Antigravity / Gemini v1internal" },
                { value: "openai", label: "OpenAI Chat Completions" },
                { value: "anthropic", label: "Anthropic Messages" },
              ]}
              buttonClassName="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
            />
          </div>

          <div className="space-y-1 flex-1 min-w-0 sm:min-w-[200px]">
            <label className="text-[var(--text-muted)]">Target Model Override</label>
            <input
              type="text"
              value={targetModel}
              onChange={(e) => setTargetModel(e.target.value)}
              className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
            />
          </div>

          <button
            type="button"
            onClick={() => void handleTranslate()}
            disabled={loading}
            className="h-9 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-50 w-full sm:w-auto"
          >
            <Play className="w-3.5 h-3.5" />
            {loading ? "Translating..." : "Translate"}
          </button>
        </div>

        {error && (
          <div className="p-4 rounded-2xl border border-rose-500/30 bg-rose-500/10 text-[var(--status-err)] text-xs">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]">
            <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              Source Payload ({sourceFormat})
            </div>
            <textarea
              rows={18}
              value={inputJson}
              onChange={(e) => setInputJson(e.target.value)}
              className="w-full p-4 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono text-xs leading-relaxed"
            />
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                Translated Output ({targetFormat}
                {result ? ` · ${result.resolvedModel}` : ""})
              </div>
              {formattedOutput && (
                <button
                  type="button"
                  onClick={() => void handleCopyOutput()}
                  className="px-3 py-1 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs flex items-center gap-1.5"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-[var(--status-ok)]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  Copy
                </button>
              )}
            </div>
            {loading ? (
              <div className="space-y-2.5 p-2" aria-hidden="true">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-4/5" />
              </div>
            ) : formattedOutput ? (
              <pre className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono text-xs overflow-auto max-h-[420px] leading-relaxed">
                {formattedOutput}
              </pre>
            ) : (
              <div className="h-[360px] flex items-center justify-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border)] rounded-2xl">
                Click Translate to preview the converted upstream payload.
              </div>
            )}
          </div>
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}
