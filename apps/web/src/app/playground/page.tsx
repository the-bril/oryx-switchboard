"use client";

import { useEffect, useRef, useState } from "react";
import { Send, Trash2 } from "lucide-react";
import { DashboardShell } from "@/components/DashboardShell";
import { MarkdownContent } from "@/components/MarkdownContent";
import { SelectMenu } from "@/components/SelectMenu";
import { Skeleton } from "@/components/Skeleton";
import { GATEWAY_URL, gatewayFetch, getSessionToken } from "@/lib/gateway";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  error?: boolean;
  meta?: string;
}

const STORAGE_MESSAGES_KEY = "oryx_playground_messages";
const STORAGE_MODEL_KEY = "oryx_playground_model";

export default function PlaygroundPage() {
  const [model, setModel] = useState("");
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      const savedMessages = window.localStorage.getItem(STORAGE_MESSAGES_KEY);
      if (savedMessages) {
        const parsed = JSON.parse(savedMessages) as unknown;
        if (Array.isArray(parsed)) {
          setMessages(
            parsed.filter(
              (m): m is ChatMessage =>
                Boolean(m) &&
                typeof m === "object" &&
                ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant") &&
                typeof (m as ChatMessage).content === "string",
            ),
          );
        }
      }
      const savedModel =
        new URLSearchParams(window.location.search).get("model") ||
        window.localStorage.getItem(STORAGE_MODEL_KEY);
      if (savedModel) setModel(savedModel);
    } catch {
      // Ignore invalid localStorage data
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      if (messages.length === 0) {
        window.localStorage.removeItem(STORAGE_MESSAGES_KEY);
      } else {
        window.localStorage.setItem(STORAGE_MESSAGES_KEY, JSON.stringify(messages.slice(-100)));
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [messages, hydrated]);

  useEffect(() => {
    if (!hydrated || !model) return;
    try {
      window.localStorage.setItem(STORAGE_MODEL_KEY, model);
    } catch {
      // Ignore
    }
  }, [model, hydrated]);

  useEffect(() => {
    gatewayFetch<{
      models: { id: string; providerId: string; available: boolean }[];
      error?: string;
    }>("/admin/models")
      .then((res) => {
        const list = res.models.map((m) => `${m.providerId}/${m.id}`);
        setAvailableModels(list);
        if (list.length > 0) {
          setModel((prev) => (prev && list.includes(prev) ? prev : list[0]!));
        } else if (res.error) {
          setModelsError(res.error);
        }
      })
      .catch((err) => {
        setModelsError(err instanceof Error ? err.message : "Failed to load models");
      })
      .finally(() => setModelsLoaded(true));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const sendMessage = async () => {
    const text = input.trim();
    if (!text || loading || !model) return;

    const history = [...messages, { role: "user" as const, content: text }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setLoading(true);

    try {
      const token = getSessionToken();
      const res = await fetch(`${GATEWAY_URL}/admin/playground/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          model,
          stream: true,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
        }),
      });

      if (!res.ok || !res.body) {
        const errBody = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(errBody?.error?.message || `HTTP ${res.status}`);
      }

      const routedAccount = res.headers.get("x-oryx-account");
      const routedStrategy = res.headers.get("x-oryx-strategy");
      const routedMeta = routedAccount
        ? `account ${routedAccount.slice(0, 8)}${routedStrategy ? ` · ${routedStrategy}` : ""}`
        : undefined;
      if (routedMeta) {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === "assistant") {
            next[next.length - 1] = { ...last, meta: routedMeta };
          }
          return next;
        });
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: string } }>;
              error?: { message?: string };
            };
            if (parsed.error?.message) throw new Error(parsed.error.message);
            const delta = parsed.choices?.[0]?.delta?.content;
            if (delta) {
              setMessages((prev) => {
                const next = [...prev];
                const last = next[next.length - 1];
                if (last?.role === "assistant") {
                  next[next.length - 1] = { ...last, content: last.content + delta };
                }
                return next;
              });
            }
          } catch (e) {
            if (e instanceof Error && !e.message.includes("JSON")) throw e;
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Request failed";
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last?.role === "assistant" && !last.content) {
          next[next.length - 1] = { role: "assistant", content: message, error: true };
        } else {
          next.push({ role: "assistant", content: message, error: true });
        }
        return next;
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendMessage();
  };

  return (
    <DashboardShell>
      <div className="flex flex-col h-[calc(100dvh-6.25rem)] md:h-[calc(100dvh-8rem)] min-h-[420px] gap-3 sm:gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Playground</h1>
            <p className="text-sm text-[var(--text-muted)] mt-0.5">
              Pilih model dan langsung chat menggunakan akun provider aktif.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <SelectMenu
              value={model}
              onChange={setModel}
              disabled={loading || availableModels.length === 0}
              placeholder={modelsLoaded ? "No connected models" : "Loading models..."}
              mono
              options={availableModels.map((id) => ({ value: id, label: id }))}
              buttonClassName="px-4 py-2 text-xs rounded-full border border-[var(--border)] bg-[var(--surface)] shadow-xs flex-1 sm:flex-none min-w-0 sm:min-w-[220px] sm:max-w-[300px]"
            />
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                disabled={loading}
                className="h-9 px-3.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--text-muted)] hover:text-[var(--text)] flex items-center gap-1.5 disabled:opacity-40 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-3.5 sm:p-5 overflow-y-auto shadow-[var(--card-shadow)] space-y-4">
          {messages.length === 0 ? (
            !modelsLoaded ? (
              <div className="space-y-4 max-w-xl mx-auto py-8" aria-hidden="true">
                <div className="flex justify-end">
                  <Skeleton className="h-10 w-56 rounded-2xl" />
                </div>
                <div className="flex justify-start">
                  <Skeleton className="h-24 w-80 max-w-full rounded-2xl" />
                </div>
                <div className="flex justify-end">
                  <Skeleton className="h-10 w-44 rounded-2xl" />
                </div>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-[var(--text-muted)] text-center px-4">
                {availableModels.length === 0
                  ? modelsError || "Belum ada model — hubungkan akun Antigravity aktif di halaman Providers."
                  : "Mulai chat dengan mengetik pesan di bawah..."}
              </div>
            )
          ) : (
            messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[82%] rounded-2xl px-3.5 sm:px-4 py-2.5 sm:py-3 text-sm break-words leading-relaxed ${
                    m.role === "user"
                      ? "bg-[var(--accent)] text-[var(--accent-contrast)] whitespace-pre-wrap"
                      : m.error
                        ? "bg-rose-500/10 border border-rose-500/30 text-[var(--status-err)] whitespace-pre-wrap"
                        : "bg-[var(--bg)] border border-[var(--border)]"
                  }`}
                >
                  {m.role === "assistant" && !m.error ? (
                    m.content ? (
                      <MarkdownContent content={m.content} />
                    ) : loading && idx === messages.length - 1 ? (
                      "..."
                    ) : (
                      ""
                    )
                  ) : (
                    m.content || (loading && idx === messages.length - 1 ? "..." : "")
                  )}
                  {m.meta && (
                    <div className="mt-1.5 text-[10px] font-mono text-[var(--text-muted)]">
                      {m.meta}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        <form
          onSubmit={handleSubmit}
          className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-2.5 flex items-end gap-2 shadow-[var(--card-shadow)]"
        >
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={model ? `Chat with ${model}...` : "Hubungkan akun Antigravity untuk memilih model..."}
            className="flex-1 resize-none bg-transparent px-3 py-2 text-sm focus:outline-none max-h-36"
          />
          <button
            type="submit"
            disabled={loading || !input.trim() || !model}
            className="h-10 px-5 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 disabled:opacity-40 shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            {loading ? "Sending..." : "Send"}
          </button>
        </form>
      </div>
    </DashboardShell>
  );
}
