"use client";

import { Check, Copy, Terminal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DashboardShell } from "@/components/DashboardShell";
import { SelectMenu } from "@/components/SelectMenu";
import { Skeleton } from "@/components/Skeleton";
import { copyToClipboard, ToastStack, useToast } from "@/components/Toast";
import { getDisplayGatewayUrl, gatewayFetch } from "@/lib/gateway";

interface ModelItem {
  id: string;
  providerId: string;
}

interface ComboRow {
  slug: string;
}

type ToolId =
  | "claude"
  | "opencode"
  | "codex"
  | "cursor"
  | "cline"
  | "roo"
  | "continue"
  | "curl";

const TOOLS: Array<{
  id: ToolId;
  name: string;
  desc: string;
  fileHint: string;
  format: "bash" | "json" | "toml";
}> = [
  {
    id: "claude",
    name: "Claude Code",
    desc: "Anthropic Messages API compatible CLI with Opus/Sonnet/Haiku aliases.",
    fileHint: "Shell env or ~/.claude/settings.json",
    format: "bash",
  },
  {
    id: "opencode",
    name: "OpenCode",
    desc: "Terminal AI coding assistant configured via opencode.json.",
    fileHint: "~/.config/opencode/opencode.json",
    format: "json",
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI",
    desc: "OpenAI-compatible Responses / Chat Completions CLI configuration.",
    fileHint: "~/.codex/config.toml",
    format: "toml",
  },
  {
    id: "cursor",
    name: "Cursor",
    desc: "Configure Custom OpenAI Base URL and API key in Cursor Settings → Models.",
    fileHint: "Cursor Settings → Models",
    format: "bash",
  },
  {
    id: "cline",
    name: "Cline / Kilo Code",
    desc: "VS Code agent using OpenAI-compatible provider endpoint.",
    fileHint: "VS Code Extension Settings",
    format: "json",
  },
  {
    id: "roo",
    name: "Roo Code",
    desc: "Configure OpenAI-compatible API provider inside Roo Code.",
    fileHint: "Roo Settings → OpenAI Compatible",
    format: "json",
  },
  {
    id: "continue",
    name: "Continue",
    desc: "Add Oryx Router to Continue config.json models array.",
    fileHint: "~/.continue/config.json",
    format: "json",
  },
  {
    id: "curl",
    name: "cURL (Quick Test)",
    desc: "Verify end-to-end streaming and routing directly from terminal.",
    fileHint: "Terminal command",
    format: "bash",
  },
];

export default function CliToolsPage() {
  const [selectedTool, setSelectedTool] = useState<ToolId>("claude");
  const [apiKeyInput, setApiKeyInput] = useState("oryx_sk_your_key");
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState("antigravity/gemini-2.5-pro");
  const [loadingModels, setLoadingModels] = useState(true);
  const [copiedBlock, setCopiedBlock] = useState(false);
  const [gatewayBaseUrl, setGatewayBaseUrl] = useState("");
  const { toasts, pushToast, dismissToast } = useToast();

  useEffect(() => {
    setGatewayBaseUrl(getDisplayGatewayUrl());
    setLoadingModels(true);
    Promise.all([
      gatewayFetch<{ models: ModelItem[] }>("/admin/models").catch(() => ({ models: [] })),
      gatewayFetch<{ combos: ComboRow[] }>("/admin/combos").catch(() => ({ combos: [] })),
    ])
      .then(([mRes, cRes]) => {
        const list = [
          ...cRes.combos.map((c) => c.slug),
          ...mRes.models.map((m) => `${m.providerId}/${m.id}`),
        ];
        setModels(list);
        if (list.length > 0) setSelectedModel(list[0]!);
      })
      .finally(() => setLoadingModels(false));
  }, []);

  const snippet = useMemo(() => {
    const key = apiKeyInput.trim() || "oryx_sk_your_key";
    const model = selectedModel || "antigravity/gemini-2.5-pro";
    const shortModel = model.replace(/^antigravity\//, "");

    switch (selectedTool) {
      case "claude":
        return `# Export environment variables
export ANTHROPIC_BASE_URL="${gatewayBaseUrl}"
export ANTHROPIC_API_KEY="${key}"
export ANTHROPIC_MODEL="${model}"
export ANTHROPIC_DEFAULT_SONNET_MODEL="${model}"
export ANTHROPIC_DEFAULT_OPUS_MODEL="${model}"
export ANTHROPIC_DEFAULT_HAIKU_MODEL="antigravity/gemini-2.5-flash"

# Launch Claude Code
claude`;
      case "opencode":
        return JSON.stringify(
          {
            $schema: "https://opencode.ai/config.json",
            provider: {
              oryx: {
                npm: "@ai-sdk/openai-compatible",
                name: "Oryx Router",
                options: {
                  baseURL: `${gatewayBaseUrl}/v1`,
                  apiKey: key,
                },
                models: {
                  [shortModel]: {
                    name: model,
                  },
                },
              },
            },
            model: `oryx/${shortModel}`,
          },
          null,
          2,
        );
      case "codex":
        return `model = "${model}"
model_provider = "oryx"

[model_providers.oryx]
name = "Oryx Router"
base_url = "${gatewayBaseUrl}/v1"
env_key = "ORYX_API_KEY"
wire_api = "chat"

# Run with:
# export ORYX_API_KEY="${key}"
# codex`;
      case "cursor":
        return `OpenAI Base URL: ${gatewayBaseUrl}/v1
API Key: ${key}
Custom Model Name: ${model}`;
      case "cline":
      case "roo":
        return JSON.stringify(
          {
            apiProvider: "openai",
            openAiBaseUrl: `${gatewayBaseUrl}/v1`,
            openAiApiKey: key,
            openAiModelId: model,
          },
          null,
          2,
        );
      case "continue":
        return JSON.stringify(
          {
            models: [
              {
                title: `Oryx · ${model}`,
                provider: "openai",
                model,
                apiBase: `${gatewayBaseUrl}/v1`,
                apiKey: key,
              },
            ],
          },
          null,
          2,
        );
      case "curl":
        return `curl -N "${gatewayBaseUrl}/v1/chat/completions" \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "stream": true,
    "messages": [{"role": "user", "content": "Hello from Oryx Router"}]
  }'`;
    }
  }, [selectedTool, apiKeyInput, selectedModel, gatewayBaseUrl]);

  const activeTool = TOOLS.find((t) => t.id === selectedTool)!;

  const handleCopySnippet = async () => {
    const ok = await copyToClipboard(snippet);
    if (ok) {
      setCopiedBlock(true);
      pushToast(`${activeTool.name} config copied`, "success");
      setTimeout(() => setCopiedBlock(false), 1600);
    } else {
      pushToast("Failed to copy snippet", "error");
    }
  };

  return (
    <DashboardShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">CLI Tools &amp; Clients</h1>
          <p className="text-sm text-[var(--text-muted)] mt-0.5">
            Ready-to-paste configurations for Claude Code, OpenCode, Codex, Cursor, Cline, and
            Continue.
          </p>
        </div>

        <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4 shadow-[var(--card-shadow)] text-xs">
          <div className="space-y-1.5">
            <label className="text-[var(--text-muted)] font-medium">API Key Placeholder</label>
            <input
              type="text"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="oryx_sk_..."
              className="w-full h-9 px-3.5 rounded-2xl border border-[var(--border)] bg-[var(--bg)] font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-[var(--text-muted)] font-medium">Target Model or Combo</label>
            {loadingModels ? (
              <Skeleton className="h-9 w-full rounded-2xl" />
            ) : (
              <SelectMenu
                value={selectedModel}
                onChange={setSelectedModel}
                mono
                options={(models.length > 0 ? models : ["antigravity/gemini-2.5-pro"]).map((m) => ({
                  value: m,
                  label: m,
                }))}
                buttonClassName="w-full h-9 px-3.5 text-xs rounded-2xl border border-[var(--border)] bg-[var(--bg)]"
              />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4">
          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-2 sm:p-3 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-x-visible shadow-[var(--card-shadow)] h-fit">
            {TOOLS.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => setSelectedTool(tool.id)}
                className={`shrink-0 lg:shrink lg:w-full text-left px-3.5 py-2 lg:py-2.5 rounded-full lg:rounded-2xl text-xs transition-colors flex items-center gap-2 lg:gap-2.5 whitespace-nowrap ${
                  selectedTool === tool.id
                    ? "bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold"
                    : "hover:bg-[var(--surface-elevated)] text-[var(--text)]"
                }`}
              >
                <Terminal className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{tool.name}</span>
              </button>
            ))}
          </div>

          <div className="border border-[var(--border)] bg-[var(--surface)] rounded-3xl p-4 sm:p-5 space-y-4 shadow-[var(--card-shadow)] min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">{activeTool.name}</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">{activeTool.desc}</p>
                <div className="mt-2 inline-flex px-2.5 py-1 rounded-full bg-[var(--bg)] border border-[var(--border)] text-[11px] font-mono text-[var(--text-muted)]">
                  {activeTool.fileHint}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopySnippet()}
                className="h-9 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:opacity-90"
              >
                {copiedBlock ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedBlock ? "Copied!" : "Copy Config"}
              </button>
            </div>

            <pre className="p-4 rounded-2xl bg-[var(--bg)] border border-[var(--border)] text-xs font-mono overflow-x-auto leading-relaxed">
              {snippet}
            </pre>
          </div>
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </DashboardShell>
  );
}
