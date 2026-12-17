import type {
  CanonicalContentPart,
  CanonicalMessage,
  CanonicalRequest,
  CanonicalResponse,
  CanonicalStreamEvent,
  CanonicalTool,
} from "@oryx/shared";
import { createSseParserStream, formatSseFrame, type RawSseEvent } from "./sse.js";

export function fromAnthropicRequest(body: Record<string, unknown>): CanonicalRequest {
  let system: string | undefined;
  if (typeof body.system === "string") {
    system = body.system;
  } else if (Array.isArray(body.system)) {
    system = (body.system as Record<string, unknown>[])
      .filter((b) => b?.type === "text" && typeof b.text === "string")
      .map((b) => String(b.text))
      .join("\n\n");
  }

  const rawMessages = Array.isArray(body.messages) ? (body.messages as Record<string, unknown>[]) : [];
  const messages: CanonicalMessage[] = [];

  for (const msg of rawMessages) {
    const role = msg.role === "assistant" ? "assistant" : "user";
    if (typeof msg.content === "string") {
      messages.push({ role, content: [{ type: "text", text: msg.content }] });
      continue;
    }
    const blocks = Array.isArray(msg.content) ? (msg.content as Record<string, unknown>[]) : [];
    const regularParts: CanonicalContentPart[] = [];
    const toolResultParts: CanonicalContentPart[] = [];

    for (const block of blocks) {
      if (block.type === "text" && typeof block.text === "string") {
        regularParts.push({ type: "text", text: block.text });
      } else if (block.type === "thinking" && typeof block.thinking === "string") {
        regularParts.push({
          type: "thinking",
          thinking: block.thinking,
          signature: typeof block.signature === "string" ? block.signature : undefined,
        });
      } else if (block.type === "image" && block.source && typeof block.source === "object") {
        const src = block.source as Record<string, unknown>;
        if (src.type === "base64" && typeof src.data === "string") {
          const mt = typeof src.media_type === "string" ? src.media_type : "image/png";
          regularParts.push({ type: "image_url", url: `data:${mt};base64,${src.data}`, mediaType: mt });
        } else if (src.type === "url" && typeof src.url === "string") {
          regularParts.push({ type: "image_url", url: src.url });
        }
      } else if (block.type === "tool_use") {
        regularParts.push({
          type: "tool_use",
          id: String(block.id ?? `toolu_${crypto.randomUUID().slice(0, 8)}`),
          name: String(block.name ?? ""),
          input: (block.input as Record<string, unknown>) ?? {},
        });
      } else if (block.type === "tool_result") {
        const contentStr =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? (block.content as Record<string, unknown>[])
                  .map((c) => (typeof c.text === "string" ? c.text : JSON.stringify(c)))
                  .join("\n")
              : JSON.stringify(block.content ?? "");
        toolResultParts.push({
          type: "tool_result",
          toolUseId: String(block.tool_use_id ?? ""),
          content: contentStr,
          isError: Boolean(block.is_error),
        });
      }
    }

    if (toolResultParts.length > 0) {
      messages.push({ role: "tool", content: toolResultParts });
    }
    if (regularParts.length > 0) {
      messages.push({ role, content: regularParts });
    }
  }

  let tools: CanonicalTool[] | undefined;
  if (Array.isArray(body.tools)) {
    tools = (body.tools as Record<string, unknown>[]).map((t) => ({
      name: String(t.name ?? ""),
      description: typeof t.description === "string" ? t.description : undefined,
      parameters: (t.input_schema as Record<string, unknown>) ?? { type: "object", properties: {} },
    }));
  }

  let toolChoice: CanonicalRequest["toolChoice"];
  if (body.tool_choice && typeof body.tool_choice === "object") {
    const tc = body.tool_choice as Record<string, unknown>;
    if (tc.type === "auto") toolChoice = "auto";
    else if (tc.type === "any") toolChoice = "required";
    else if (tc.type === "none") toolChoice = "none";
    else if (tc.type === "tool" && typeof tc.name === "string") {
      toolChoice = { type: "tool", name: tc.name };
    }
  }

  let thinking: CanonicalRequest["thinking"];
  if (body.thinking && typeof body.thinking === "object") {
    const th = body.thinking as Record<string, unknown>;
    if (th.type === "enabled") {
      thinking = {
        enabled: true,
        budgetTokens: typeof th.budget_tokens === "number" ? th.budget_tokens : 4096,
      };
    }
  }

  return {
    model: String(body.model ?? ""),
    messages,
    system,
    maxTokens: typeof body.max_tokens === "number" ? body.max_tokens : 4096,
    temperature: typeof body.temperature === "number" ? body.temperature : undefined,
    topP: typeof body.top_p === "number" ? body.top_p : undefined,
    stopSequences: Array.isArray(body.stop_sequences) ? body.stop_sequences.map(String) : undefined,
    stream: Boolean(body.stream),
    tools,
    toolChoice,
    thinking,
    sourceFormat: "anthropic",
  };
}

export function toAnthropicRequest(req: CanonicalRequest, targetModel?: string): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];

  for (const msg of req.messages) {
    if (msg.role === "tool") {
      const blocks = msg.content
        .filter((p): p is Extract<CanonicalContentPart, { type: "tool_result" }> => p.type === "tool_result")
        .map((p) => ({
          type: "tool_result",
          tool_use_id: p.toolUseId,
          content: p.content,
          ...(p.isError ? { is_error: true } : {}),
        }));
      if (blocks.length > 0) messages.push({ role: "user", content: blocks });
      continue;
    }

    const blocks: Record<string, unknown>[] = [];
    for (const part of msg.content) {
      if (part.type === "text") {
        blocks.push({ type: "text", text: part.text });
      } else if (part.type === "thinking") {
        blocks.push({
          type: "thinking",
          thinking: part.thinking,
          ...(part.signature ? { signature: part.signature } : {}),
        });
      } else if (part.type === "image_url") {
        if (part.url.startsWith("data:")) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(part.url);
          if (match) {
            blocks.push({
              type: "image",
              source: { type: "base64", media_type: match[1], data: match[2] },
            });
          }
        } else {
          blocks.push({ type: "image", source: { type: "url", url: part.url } });
        }
      } else if (part.type === "tool_use") {
        blocks.push({
          type: "tool_use",
          id: part.id,
          name: part.name,
          input: part.input,
        });
      }
    }
    messages.push({ role: msg.role === "assistant" ? "assistant" : "user", content: blocks });
  }

  const out: Record<string, unknown> = {
    model: targetModel ?? req.model,
    max_tokens: req.maxTokens ?? 4096,
    messages,
    stream: req.stream,
  };
  if (req.system) out.system = req.system;
  if (req.temperature !== undefined) out.temperature = req.temperature;
  if (req.topP !== undefined) out.top_p = req.topP;
  if (req.stopSequences && req.stopSequences.length > 0) out.stop_sequences = req.stopSequences;
  if (req.tools && req.tools.length > 0) {
    out.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }
  if (req.toolChoice) {
    if (req.toolChoice === "auto") out.tool_choice = { type: "auto" };
    else if (req.toolChoice === "required") out.tool_choice = { type: "any" };
    else if (req.toolChoice === "none") out.tool_choice = { type: "none" };
    else out.tool_choice = { type: "tool", name: req.toolChoice.name };
  }
  if (req.thinking?.enabled) {
    out.thinking = { type: "enabled", budget_tokens: req.thinking.budgetTokens ?? 4096 };
  }
  return out;
}

export function fromAnthropicResponse(body: Record<string, unknown>): CanonicalResponse {
  const blocks = Array.isArray(body.content) ? (body.content as Record<string, unknown>[]) : [];
  const content: CanonicalContentPart[] = [];

  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") {
      content.push({ type: "text", text: b.text });
    } else if (b.type === "thinking" && typeof b.thinking === "string") {
      content.push({
        type: "thinking",
        thinking: b.thinking,
        signature: typeof b.signature === "string" ? b.signature : undefined,
      });
    } else if (b.type === "tool_use") {
      content.push({
        type: "tool_use",
        id: String(b.id ?? `toolu_${crypto.randomUUID().slice(0, 8)}`),
        name: String(b.name ?? ""),
        input: (b.input as Record<string, unknown>) ?? {},
      });
    }
  }

  const sr = String(body.stop_reason ?? "end_turn");
  const stopReason: CanonicalResponse["stopReason"] =
    sr === "max_tokens" ? "length" : sr === "tool_use" ? "tool_use" : "stop";

  const u = (body.usage ?? {}) as Record<string, unknown>;
  return {
    id: String(body.id ?? `msg_${crypto.randomUUID()}`),
    model: String(body.model ?? ""),
    content,
    stopReason,
    usage: {
      inputTokens: Number(u.input_tokens ?? 0),
      outputTokens: Number(u.output_tokens ?? 0),
      cachedTokens: typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : undefined,
    },
  };
}

export function toAnthropicResponse(res: CanonicalResponse): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  for (const part of res.content) {
    if (part.type === "thinking") {
      content.push({
        type: "thinking",
        thinking: part.thinking,
        ...(part.signature ? { signature: part.signature } : {}),
      });
    } else if (part.type === "text") {
      content.push({ type: "text", text: part.text });
    } else if (part.type === "tool_use") {
      content.push({ type: "tool_use", id: part.id, name: part.name, input: part.input });
    }
  }

  const stopReason =
    res.stopReason === "tool_use"
      ? "tool_use"
      : res.stopReason === "length"
        ? "max_tokens"
        : "end_turn";

  return {
    id: res.id,
    type: "message",
    role: "assistant",
    model: res.model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: res.usage.inputTokens,
      output_tokens: res.usage.outputTokens,
      ...(res.usage.cachedTokens !== undefined
        ? { cache_read_input_tokens: res.usage.cachedTokens }
        : {}),
    },
  };
}

export function parseAnthropicSseStream(
  rawStream: ReadableStream<Uint8Array>,
): ReadableStream<CanonicalStreamEvent> {
  return rawStream.pipeThrough(createSseParserStream()).pipeThrough(
    new TransformStream<RawSseEvent, CanonicalStreamEvent>({
      transform(sse, controller) {
        if (!sse.data) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(sse.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = sse.event ?? String(parsed.type ?? "");

        if (type === "message_start") {
          const msg = (parsed.message ?? {}) as Record<string, unknown>;
          const u = (msg.usage ?? {}) as Record<string, unknown>;
          controller.enqueue({
            type: "message_start",
            id: String(msg.id ?? `msg_${crypto.randomUUID()}`),
            model: String(msg.model ?? ""),
            inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : undefined,
          });
          return;
        }
        if (type === "content_block_start") {
          const block = (parsed.content_block ?? {}) as Record<string, unknown>;
          if (block.type === "tool_use") {
            controller.enqueue({
              type: "tool_use_start",
              index: Number(parsed.index ?? 0),
              id: String(block.id ?? ""),
              name: String(block.name ?? ""),
            });
          }
          return;
        }
        if (type === "content_block_delta") {
          const delta = (parsed.delta ?? {}) as Record<string, unknown>;
          if (delta.type === "text_delta" && typeof delta.text === "string") {
            controller.enqueue({ type: "text_delta", delta: delta.text });
          } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
            controller.enqueue({ type: "thinking_delta", delta: delta.thinking });
          } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
            controller.enqueue({
              type: "tool_use_delta",
              index: Number(parsed.index ?? 0),
              partialJson: delta.partial_json,
            });
          }
          return;
        }
        if (type === "message_delta") {
          const delta = (parsed.delta ?? {}) as Record<string, unknown>;
          const u = (parsed.usage ?? {}) as Record<string, unknown>;
          const sr = typeof delta.stop_reason === "string" ? delta.stop_reason : undefined;
          controller.enqueue({
            type: "message_delta",
            stopReason: sr === "tool_use" ? "tool_use" : sr === "max_tokens" ? "length" : sr ? "stop" : undefined,
            usage: typeof u.output_tokens === "number" ? { outputTokens: u.output_tokens } : undefined,
          });
          return;
        }
        if (type === "message_stop") {
          controller.enqueue({ type: "message_stop" });
          return;
        }
        if (type === "error") {
          const err = (parsed.error ?? {}) as Record<string, unknown>;
          controller.enqueue({
            type: "error",
            error: String(err.message ?? "Anthropic stream error"),
            code: typeof err.type === "string" ? err.type : undefined,
          });
        }
      },
    }),
  );
}

export function encodeAnthropicSseStream(
  events: ReadableStream<CanonicalStreamEvent>,
  fallbackModel = "oryx",
): ReadableStream<Uint8Array> {
  let blockIndex = -1;
  let activeBlockType: "thinking" | "text" | "tool_use" | null = null;
  let started = false;
  let inputTokens = 0;

  const closeCurrentBlock = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (activeBlockType !== null && blockIndex >= 0) {
      controller.enqueue(
        formatSseFrame(JSON.stringify({ type: "content_block_stop", index: blockIndex }), "content_block_stop"),
      );
      activeBlockType = null;
    }
  };

  return events.pipeThrough(
    new TransformStream<CanonicalStreamEvent, Uint8Array>({
      transform(ev, controller) {
        if (ev.type === "message_start") {
          started = true;
          inputTokens = ev.inputTokens ?? 0;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "message_start",
                message: {
                  id: ev.id,
                  type: "message",
                  role: "assistant",
                  model: ev.model || fallbackModel,
                  content: [],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: inputTokens, output_tokens: 0 },
                },
              }),
              "message_start",
            ),
          );
          return;
        }

        if (!started) {
          started = true;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "message_start",
                message: {
                  id: `msg_${crypto.randomUUID()}`,
                  type: "message",
                  role: "assistant",
                  model: fallbackModel,
                  content: [],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: { input_tokens: 0, output_tokens: 0 },
                },
              }),
              "message_start",
            ),
          );
        }

        if (ev.type === "thinking_delta") {
          if (activeBlockType !== "thinking") {
            closeCurrentBlock(controller);
            blockIndex += 1;
            activeBlockType = "thinking";
            controller.enqueue(
              formatSseFrame(
                JSON.stringify({
                  type: "content_block_start",
                  index: blockIndex,
                  content_block: { type: "thinking", thinking: "" },
                }),
                "content_block_start",
              ),
            );
          }
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "content_block_delta",
                index: blockIndex,
                delta: { type: "thinking_delta", thinking: ev.delta },
              }),
              "content_block_delta",
            ),
          );
          return;
        }

        if (ev.type === "text_delta") {
          if (activeBlockType !== "text") {
            closeCurrentBlock(controller);
            blockIndex += 1;
            activeBlockType = "text";
            controller.enqueue(
              formatSseFrame(
                JSON.stringify({
                  type: "content_block_start",
                  index: blockIndex,
                  content_block: { type: "text", text: "" },
                }),
                "content_block_start",
              ),
            );
          }
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "content_block_delta",
                index: blockIndex,
                delta: { type: "text_delta", text: ev.delta },
              }),
              "content_block_delta",
            ),
          );
          return;
        }

        if (ev.type === "tool_use_start") {
          closeCurrentBlock(controller);
          blockIndex += 1;
          activeBlockType = "tool_use";
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "content_block_start",
                index: blockIndex,
                content_block: { type: "tool_use", id: ev.id, name: ev.name, input: {} },
              }),
              "content_block_start",
            ),
          );
          return;
        }

        if (ev.type === "tool_use_delta") {
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "content_block_delta",
                index: blockIndex,
                delta: { type: "input_json_delta", partial_json: ev.partialJson },
              }),
              "content_block_delta",
            ),
          );
          return;
        }

        if (ev.type === "message_delta") {
          if (ev.stopReason) {
            closeCurrentBlock(controller);
          }
          const stopReason =
            ev.stopReason === "tool_use"
              ? "tool_use"
              : ev.stopReason === "length"
                ? "max_tokens"
                : ev.stopReason
                  ? "end_turn"
                  : undefined;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                type: "message_delta",
                delta: { ...(stopReason ? { stop_reason: stopReason, stop_sequence: null } : {}) },
                usage: { output_tokens: ev.usage?.outputTokens ?? 0 },
              }),
              "message_delta",
            ),
          );
          return;
        }

        if (ev.type === "message_stop") {
          closeCurrentBlock(controller);
          controller.enqueue(
            formatSseFrame(JSON.stringify({ type: "message_stop" }), "message_stop"),
          );
          return;
        }

        if (ev.type === "error") {
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({ type: "error", error: { type: ev.code ?? "api_error", message: ev.error } }),
              "error",
            ),
          );
        }
      },
    }),
  );
}
