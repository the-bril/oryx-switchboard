"use client";

import { Check, Copy, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { getDisplayGatewayUrl } from "@/lib/gateway";

interface SkillCard {
  id: string;
  title: string;
  badge: string;
  description: string;
  content: string;
}

export default function SkillsAndSaverPage() {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [gatewayBaseUrl, setGatewayBaseUrl] = useState("");
  const { toasts, pushToast, dismissToast } = useToast();

  useEffect(() => {
    setGatewayBaseUrl(getDisplayGatewayUrl());
  }, []);

  const cards: SkillCard[] = [
    {
      id: "agent-skill",
      title: "ORYX_ROUTER_SKILL.md",
      badge: "Agent Skill",
      description:
        "Drop into your coding agent workspace so it knows how to call Oryx Router endpoints and combos.",
      content: `# Oryx Router Skill
- OpenAI Base URL: ${gatewayBaseUrl}/v1
- Anthropic Base URL: ${gatewayBaseUrl}
- Discovery: GET ${gatewayBaseUrl}/v1/models (includes active combos & live Antigravity models)
- Chat: POST ${gatewayBaseUrl}/v1/chat/completions
- Messages: POST ${gatewayBaseUrl}/v1/messages`,
    },
    {
      id: "token-saver-prompt",
      title: "Token-Saver System Prompt",
      badge: "Token Saver",
      description:
        "Compact instruction block to curb verbose output, avoid echoing unchanged files, and maximize prompt-cache hits.",
      content: `Be terse and direct. Read only the smallest relevant file slices. Edit surgically without reprinting unchanged code. Prefer single-pass answers over multi-step commentary. Keep tool outputs minimal and never repeat instructions back.`,
    },
    {
      id: "sticky-cache-tip",
      title: "Prompt-Cache Sticky Routing",
      badge: "Cache Tip",
      description:
        "Set Sticky Requests per Account = 3–5 in Settings so multi-turn coding sessions hit the same Antigravity account cache before rotating.",
      content: `Settings → Sticky Requests per Account: 3
Settings → Max Failover Retries: 8
Use a Combo (e.g. coding-auto) with fast flash fallback when primary quota hits 429.`,
    },
  ];

  const handleCopy = async (card: SkillCard) => {
    const ok = await copyToClipboard(card.content);
    if (ok) {
      setCopiedId(card.id);
      pushToast(`${card.title} copied`, "success");
      setTimeout(() => setCopiedId((prev) => (prev === card.id ? null : prev)), 1500);
    } else {
      pushToast("Failed to copy", "error");
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Skills &amp; Token Saver</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Copyable coding-agent skills and token-efficiency presets tuned for Oryx Router.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {cards.map((card) => (
            <div
              key={card.id}
              className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 space-y-3 shadow-[var(--card-shadow)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[var(--text-muted)]" />
                    <h2 className="text-sm font-semibold">{card.title}</h2>
                    <span className="px-2 py-0.5 rounded-full bg-[var(--pastel-lavender)] text-[10px] font-semibold">
                      {card.badge}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-1">{card.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(card)}
                  className="h-8 px-3 rounded-full border border-[var(--border)] bg-[var(--bg)] text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--surface-elevated)] shrink-0"
                >
                  {copiedId === card.id ? (
                    <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === card.id ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className="p-3.5 rounded-2xl bg-[var(--bg)] border border-[var(--border)] text-xs font-mono whitespace-pre-wrap leading-relaxed">
                {card.content}
              </pre>
            </div>
          ))}
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}
