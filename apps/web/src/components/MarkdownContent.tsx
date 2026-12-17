"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

// ponytail: lightweight React markdown renderer (no extra deps); swap for react-markdown + remark-gfm if math/HTML embeds are needed.

function safeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) return trimmed;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index));
    }
    const token = match[0];
    const k = `${keyPrefix}-${idx++}`;

    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={k}
          className="px-1.5 py-0.5 rounded-md bg-[var(--surface-elevated)] border border-[var(--border)] font-mono text-[12px]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={k} className="font-semibold">
          {renderInline(token.slice(2, -2), k)}
        </strong>,
      );
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={k} className="opacity-70">
          {renderInline(token.slice(2, -2), k)}
        </del>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push(
        <em key={k} className="italic">
          {renderInline(token.slice(1, -1), k)}
        </em>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const href = safeHref(match[3]);
      if (href) {
        nodes.push(
          <a
            key={k}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 text-emerald-600 dark:text-emerald-400 hover:opacity-80"
          >
            {match[2]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }

    last = match.index + token.length;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="my-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-[var(--border)] bg-[var(--surface-elevated)] text-[11px] font-mono text-[var(--text-muted)]">
        <span>{lang || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 hover:text-[var(--text)]"
        >
          {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="p-3.5 text-xs font-mono overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderBlocks(text: string, prefix: string): ReactNode[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let bIdx = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const k = `${prefix}-b${bIdx++}`;

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(<hr key={k} className="my-2 border-[var(--border)]" />);
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const content = renderInline(headingMatch[2]!, k);
      const cls =
        level === 1
          ? "text-base font-bold mt-2 mb-1"
          : level === 2
            ? "text-[15px] font-bold mt-2 mb-1"
            : "text-sm font-semibold mt-1.5 mb-0.5";
      out.push(
        <div key={k} className={cls}>
          {content}
        </div>,
      );
      i += 1;
      continue;
    }

    // Table
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1]!)
    ) {
      const headers = parseTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes("|")) {
        rows.push(parseTableRow(lines[i]!));
        i += 1;
      }
      out.push(
        <div key={k} className="my-2 overflow-x-auto rounded-2xl border border-[var(--border)]">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-[var(--surface-elevated)]">
              <tr>
                {headers.map((h, hi) => (
                  <th key={`${k}-h${hi}`} className="px-3 py-2 font-semibold border-b border-[var(--border)]">
                    {renderInline(h, `${k}-h${hi}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={`${k}-r${ri}`} className="border-b last:border-b-0 border-[var(--border)]">
                  {headers.map((_, ci) => (
                    <td key={`${k}-r${ri}-c${ci}`} className="px-3 py-1.5">
                      {renderInline(r[ci] ?? "", `${k}-r${ri}-c${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith(">")) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(
        <blockquote
          key={k}
          className="my-1.5 pl-3 border-l-2 border-[var(--text-muted)]/40 text-[var(--text-muted)] space-y-1"
        >
          {quoteLines.map((ql, qi) => (
            <p key={`${k}-q${qi}`}>{renderInline(ql, `${k}-q${qi}`)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.trim().replace(/^[-*+]\s+/, ""));
        i += 1;
      }
      out.push(
        <ul key={k} className="my-1.5 pl-5 list-disc space-y-1">
          {items.map((item, li) => (
            <li key={`${k}-li${li}`}>{renderInline(item, `${k}-li${li}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      out.push(
        <ol key={k} className="my-1.5 pl-5 list-decimal space-y-1">
          {items.map((item, li) => (
            <li key={`${k}-ol${li}`}>{renderInline(item, `${k}-ol${li}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (stop before blank lines or block starters)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(#{1,4}\s+|[-*+]\s+|\d+\.\s+|>\s?|(-{3,}|\*{3,}|_{3,})$)/.test(curTrim)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    out.push(
      <p key={k} className="leading-relaxed whitespace-pre-wrap">
        {renderInline(paraLines.join("\n"), k)}
      </p>,
    );
  }

  return out;
}

export function MarkdownContent({ content }: { content: string }) {
  // Split by fenced code blocks (supports unclosed trailing fence while streaming)
  const parts: Array<{ type: "text" | "code"; value: string; lang?: string }> = [];
  const fenceRe = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRe.exec(content)) !== null) {
    if (match.index > last) {
      parts.push({ type: "text", value: content.slice(last, match.index) });
    }
    parts.push({
      type: "code",
      lang: (match[1] ?? "").trim(),
      value: match[2]!.replace(/\n$/, ""),
    });
    last = match.index + match[0].length;
  }

  if (last < content.length) {
    parts.push({ type: "text", value: content.slice(last) });
  }

  return (
    <div className="space-y-2 break-words text-sm">
      {parts.map((part, idx) =>
        part.type === "code" ? (
          <CodeBlock key={`c-${idx}`} lang={part.lang ?? ""} code={part.value} />
        ) : (
          <div key={`t-${idx}`} className="space-y-1.5">
            {renderBlocks(part.value, `t-${idx}`)}
          </div>
        ),
      )}
    </div>
  );
}
