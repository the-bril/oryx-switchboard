import type {
  CanonicalContentPart,
  CanonicalMessage,
  CanonicalRequest,
  CanonicalResponse,
  CanonicalStreamEvent,
  CanonicalTool,
} from "@oryx/shared";
import { createSseParserStream, formatSseFrame, type RawSseEvent } from "./sse.js";

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : { raw };
  } catch {
    return { raw };
  }
}

export function fromOpenAIRequest(body: Record<string, unknown>): CanonicalRequest {
  const rawMessages = Array.isArray(body.messages) ? (body.messages as Record<string, unknown>[]) : [];
  const systemParts: string[] = [];
  const messages: CanonicalMessage[] = [];

  for (const msg of rawMessages) {
    const role = String(msg.role ?? "user");
    if (role === "system" || role === "developer") {
      if (typeof msg.content === "string") {
        systemParts.push(msg.content);
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content as Record<string, unknown>[]) {
          if (p?.type === "text" && typeof p.text === "string") systemParts.push(p.text);
        }
      }
      continue;
    }

    if (role === "tool") {
      const contentStr =
        typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
      messages.push({
        role: "tool",
        toolCallId: typeof msg.tool_call_id === "string" ? msg.tool_call_id : undefined,
        content: [
          {
            type: "tool_result",
            toolUseId: typeof msg.tool_call_id === "string" ? msg.tool_call_id : "unknown",
            content: contentStr,
          },
        ],
      });
      continue;
    }

    const parts: CanonicalContentPart[] = [];
    if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
      parts.push({ type: "thinking", thinking: msg.reasoning_content });
    }
    if (typeof msg.content === "string") {
      if (msg.content.length > 0) parts.push({ type: "text", text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const p of msg.content as Record<string, unknown>[]) {
        if (p?.type === "text" && typeof p.text === "string") {
          parts.push({ type: "text", text: p.text });
        } else if (p?.type === "image_url" && p.image_url && typeof p.image_url === "object") {
          const img = p.image_url as Record<string, unknown>;
          if (typeof img.url === "string") {
            parts.push({ type: "image_url", url: img.url });
          }
        }
      }
    }

    if (Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls as Record<string, unknown>[]) {
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        parts.push({
          type: "tool_use",
          id: typeof tc.id === "string" ? tc.id : `call_${crypto.randomUUID().slice(0, 8)}`,
          name: String(fn.name ?? ""),
          input: typeof fn.arguments === "string" ? safeJsonParse(fn.arguments) : ((fn.arguments as Record<string, unknown>) ?? {}),
        });
      }
    }

    messages.push({
      role: role === "assistant" ? "assistant" : "user",
      content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
      name: typeof msg.name === "string" ? msg.name : undefined,
    });
  }

  let tools: CanonicalTool[] | undefined;
  if (Array.isArray(body.tools)) {
    tools = (body.tools as Record<string, unknown>[]).map((t) => {
      const fn = (t.function ?? t) as Record<string, unknown>;
      return {
        name: String(fn.name ?? ""),
        description: typeof fn.description === "string" ? fn.description : undefined,
        parameters: (fn.parameters as Record<string, unknown>) ?? { type: "object", properties: {} },
      };
    });
  }

  let toolChoice: CanonicalRequest["toolChoice"];
  if (body.tool_choice === "auto" || body.tool_choice === "none" || body.tool_choice === "required") {
    toolChoice = body.tool_choice;
  } else if (body.tool_choice && typeof body.tool_choice === "object") {
    const tc = body.tool_choice as Record<string, unknown>;
    const fn = tc.function as Record<string, unknown> | undefined;
    if (fn && typeof fn.name === "string") {
      toolChoice = { type: "tool", name: fn.name };
    }
  }

  let responseFormat: CanonicalRequest["responseFormat"];
  if (body.response_format && typeof body.response_format === "object") {
    const rf = body.response_format as Record<string, unknown>;
    if (rf.type === "json_object") {
      responseFormat = { type: "json_object" };
    } else if (rf.type === "json_schema" && rf.json_schema && typeof rf.json_schema === "object") {
      const js = rf.json_schema as Record<string, unknown>;
      responseFormat = {
        type: "json_schema",
        name: typeof js.name === "string" ? js.name : undefined,
        schema: (js.schema as Record<string, unknown>) ?? {},
      };
    }
  }

  let thinking: CanonicalRequest["thinking"];
  if (typeof body.reasoning_effort === "string") {
    const budgetMap: Record<string, number> = { low: 2048, medium: 8192, high: 16384 };
    thinking = { enabled: true, budgetTokens: budgetMap[body.reasoning_effort] ?? 8192 };
  }

  const stop = body.stop;
  const stopSequences = typeof stop === "string" ? [stop] : Array.isArray(stop) ? stop.map(String) : undefined;

  return {
    model: String(body.model ?? ""),
    messages,
    system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
    maxTokens:
      typeof body.max_completion_tokens === "number"
        ? body.max_completion_tokens
        : typeof body.max_tokens === "number"
          ? body.max_tokens
          : undefined,
    temperature: typeof body.temperature === "number" ? body.temperature : undefined,
    topP: typeof body.top_p === "number" ? body.top_p : undefined,
    stopSequences,
    stream: Boolean(body.stream),
    tools,
    toolChoice,
    responseFormat,
    thinking,
    sourceFormat: "openai",
  };
}

export function toOpenAIRequest(req: CanonicalRequest, targetModel?: string): Record<string, unknown> {
  const messages: Record<string, unknown>[] = [];
  if (req.system) {
    messages.push({ role: "system", content: req.system });
  }

  for (const msg of req.messages) {
    if (msg.role === "tool") {
      for (const part of msg.content) {
        if (part.type === "tool_result") {
          messages.push({
            role: "tool",
            tool_call_id: part.toolUseId,
            content: part.content,
          });
        }
      }
      continue;
    }

    const textParts: Record<string, unknown>[] = [];
    const toolCalls: Record<string, unknown>[] = [];
    let reasoningContent = "";

    for (const part of msg.content) {
      if (part.type === "text") {
        textParts.push({ type: "text", text: part.text });
      } else if (part.type === "image_url") {
        textParts.push({ type: "image_url", image_url: { url: part.url } });
      } else if (part.type === "thinking") {
        reasoningContent += part.thinking;
      } else if (part.type === "tool_use") {
        toolCalls.push({
          id: part.id,
          type: "function",
          function: {
            name: part.name,
            arguments: JSON.stringify(part.input ?? {}),
          },
        });
      }
    }

    const outMsg: Record<string, unknown> = { role: msg.role };
    if (textParts.length === 1 && textParts[0]?.type === "text") {
      outMsg.content = textParts[0].text;
    } else if (textParts.length > 0) {
      outMsg.content = textParts;
    } else {
      outMsg.content = toolCalls.length > 0 ? null : "";
    }
    if (toolCalls.length > 0) outMsg.tool_calls = toolCalls;
    if (reasoningContent) outMsg.reasoning_content = reasoningContent;
    messages.push(outMsg);
  }

  const out: Record<string, unknown> = {
    model: targetModel ?? req.model,
    messages,
    stream: req.stream,
  };
  if (req.stream) out.stream_options = { include_usage: true };
  if (req.maxTokens !== undefined) out.max_tokens = req.maxTokens;
  if (req.temperature !== undefined) out.temperature = req.temperature;
  if (req.topP !== undefined) out.top_p = req.topP;
  if (req.stopSequences && req.stopSequences.length > 0) out.stop = req.stopSequences;
  if (req.tools && req.tools.length > 0) {
    out.tools = req.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
  if (req.toolChoice) {
    if (typeof req.toolChoice === "string") {
      out.tool_choice = req.toolChoice;
    } else {
      out.tool_choice = { type: "function", function: { name: req.toolChoice.name } };
    }
  }
  if (req.responseFormat) {
    if (req.responseFormat.type === "json_object") {
      out.response_format = { type: "json_object" };
    } else if (req.responseFormat.type === "json_schema") {
      out.response_format = {
        type: "json_schema",
        json_schema: {
          name: req.responseFormat.name ?? "response",
          schema: req.responseFormat.schema,
          strict: true,
        },
      };
    }
  }
  return out;
}

export function fromOpenAIResponse(body: Record<string, unknown>): CanonicalResponse {
  const choices = Array.isArray(body.choices) ? (body.choices as Record<string, unknown>[]) : [];
  const first = choices[0] ?? {};
  const msg = (first.message ?? {}) as Record<string, unknown>;
  const content: CanonicalContentPart[] = [];

  if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
    content.push({ type: "thinking", thinking: msg.reasoning_content });
  }
  if (typeof msg.content === "string" && msg.content.length > 0) {
    content.push({ type: "text", text: msg.content });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls as Record<string, unknown>[]) {
      const fn = (tc.function ?? {}) as Record<string, unknown>;
      content.push({
        type: "tool_use",
        id: String(tc.id ?? `call_${crypto.randomUUID().slice(0, 8)}`),
        name: String(fn.name ?? ""),
        input: typeof fn.arguments === "string" ? safeJsonParse(fn.arguments) : ((fn.arguments as Record<string, unknown>) ?? {}),
      });
    }
  }

  const finish = String(first.finish_reason ?? "stop");
  const stopReason: CanonicalResponse["stopReason"] =
    finish === "length"
      ? "length"
      : finish === "tool_calls"
        ? "tool_use"
        : finish === "content_filter"
          ? "content_filter"
          : "stop";

  const usageObj = (body.usage ?? {}) as Record<string, unknown>;
  const details = (usageObj.completion_tokens_details ?? {}) as Record<string, unknown>;
  const promptDetails = (usageObj.prompt_tokens_details ?? {}) as Record<string, unknown>;

  return {
    id: String(body.id ?? `chatcmpl_${crypto.randomUUID()}`),
    model: String(body.model ?? ""),
    content,
    stopReason,
    usage: {
      inputTokens: Number(usageObj.prompt_tokens ?? 0),
      outputTokens: Number(usageObj.completion_tokens ?? 0),
      cachedTokens: typeof promptDetails.cached_tokens === "number" ? promptDetails.cached_tokens : undefined,
      reasoningTokens:
        typeof details.reasoning_tokens === "number" ? details.reasoning_tokens : undefined,
    },
  };
}

export function toOpenAIResponse(res: CanonicalResponse): Record<string, unknown> {
  let text = "";
  let reasoning = "";
  const toolCalls: Record<string, unknown>[] = [];

  for (const part of res.content) {
    if (part.type === "text") text += part.text;
    else if (part.type === "thinking") reasoning += part.thinking;
    else if (part.type === "tool_use") {
      toolCalls.push({
        id: part.id,
        type: "function",
        function: { name: part.name, arguments: JSON.stringify(part.input ?? {}) },
      });
    }
  }

  const finishReason =
    res.stopReason === "tool_use"
      ? "tool_calls"
      : res.stopReason === "length"
        ? "length"
        : res.stopReason === "content_filter"
          ? "content_filter"
          : "stop";

  const message: Record<string, unknown> = {
    role: "assistant",
    content: text.length > 0 ? text : toolCalls.length > 0 ? null : "",
  };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;

  return {
    id: res.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: res.model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: res.usage.inputTokens,
      completion_tokens: res.usage.outputTokens,
      total_tokens: res.usage.inputTokens + res.usage.outputTokens,
      ...(res.usage.cachedTokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: res.usage.cachedTokens } }
        : {}),
      ...(res.usage.reasoningTokens !== undefined
        ? { completion_tokens_details: { reasoning_tokens: res.usage.reasoningTokens } }
        : {}),
    },
  };
}

export function parseOpenAISseStream(
  rawStream: ReadableStream<Uint8Array>,
): ReadableStream<CanonicalStreamEvent> {
  let started = false;
  return rawStream.pipeThrough(createSseParserStream()).pipeThrough(
    new TransformStream<RawSseEvent, CanonicalStreamEvent>({
      transform(sse, controller) {
        if (!sse.data) return;
        if (sse.data === "[DONE]") {
          controller.enqueue({ type: "message_stop" });
          return;
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(sse.data) as Record<string, unknown>;
        } catch {
          return;
        }

        if (!started) {
          started = true;
          controller.enqueue({
            type: "message_start",
            id: String(parsed.id ?? `chatcmpl_${crypto.randomUUID()}`),
            model: String(parsed.model ?? ""),
          });
        }

        if (parsed.usage && typeof parsed.usage === "object") {
          const u = parsed.usage as Record<string, unknown>;
          controller.enqueue({
            type: "message_delta",
            usage: {
              inputTokens: Number(u.prompt_tokens ?? 0),
              outputTokens: Number(u.completion_tokens ?? 0),
            },
          });
        }

        const choices = Array.isArray(parsed.choices)
          ? (parsed.choices as Record<string, unknown>[])
          : [];
        const first = choices[0];
        if (!first) return;

        const delta = (first.delta ?? {}) as Record<string, unknown>;
        if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
          controller.enqueue({ type: "thinking_delta", delta: delta.reasoning_content });
        }
        if (typeof delta.content === "string" && delta.content.length > 0) {
          controller.enqueue({ type: "text_delta", delta: delta.content });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls as Record<string, unknown>[]) {
            const idx = Number(tc.index ?? 0);
            const fn = (tc.function ?? {}) as Record<string, unknown>;
            if (typeof tc.id === "string" && typeof fn.name === "string") {
              controller.enqueue({
                type: "tool_use_start",
                index: idx,
                id: tc.id,
                name: fn.name,
              });
            }
            if (typeof fn.arguments === "string" && fn.arguments.length > 0) {
              controller.enqueue({
                type: "tool_use_delta",
                index: idx,
                partialJson: fn.arguments,
              });
            }
          }
        }
        if (first.finish_reason) {
          const fr = String(first.finish_reason);
          controller.enqueue({
            type: "message_delta",
            stopReason: fr === "tool_calls" ? "tool_use" : fr === "length" ? "length" : "stop",
          });
        }
      },
    }),
  );
}

export function encodeOpenAISseStream(
  events: ReadableStream<CanonicalStreamEvent>,
  fallbackModel = "oryx",
): ReadableStream<Uint8Array> {
  let id = `chatcmpl_${crypto.randomUUID()}`;
  let model = fallbackModel;
  const created = Math.floor(Date.now() / 1000);
  let sentRole = false;
  let finished = false;

  return events.pipeThrough(
    new TransformStream<CanonicalStreamEvent, Uint8Array>({
      transform(ev, controller) {
        if (ev.type === "message_start") {
          id = ev.id || id;
          model = ev.model || model;
          if (!sentRole) {
            sentRole = true;
            controller.enqueue(
              formatSseFrame(
                JSON.stringify({
                  id,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
                }),
              ),
            );
          }
          return;
        }
        if (ev.type === "thinking_delta") {
          if (finished) return;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [{ index: 0, delta: { reasoning_content: ev.delta }, finish_reason: null }],
              }),
            ),
          );
          return;
        }
        if (ev.type === "text_delta") {
          if (finished) return;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [{ index: 0, delta: { content: ev.delta }, finish_reason: null }],
              }),
            ),
          );
          return;
        }
        if (ev.type === "tool_use_start") {
          if (finished) return;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: ev.index,
                          id: ev.id,
                          type: "function",
                          function: { name: ev.name, arguments: "" },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              }),
            ),
          );
          return;
        }
        if (ev.type === "tool_use_delta") {
          if (finished) return;
          controller.enqueue(
            formatSseFrame(
              JSON.stringify({
                id,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [{ index: ev.index, function: { arguments: ev.partialJson } }],
                    },
                    finish_reason: null,
                  },
                ],
              }),
            ),
          );
          return;
        }
        if (ev.type === "message_delta") {
          const rawFinish =
            ev.stopReason === "tool_use"
              ? "tool_calls"
              : ev.stopReason === "length"
                ? "length"
                : ev.stopReason
                  ? "stop"
                  : null;
          const finishReason = !finished ? rawFinish : null;
          if (finishReason) finished = true;
          if (!finishReason && !ev.usage) return;
          const payload: Record<string, unknown> = {
            id,
            object: "chat.completion.chunk",
            created,
            model,
            choices: finishReason
              ? [{ index: 0, delta: {}, finish_reason: finishReason }]
              : [],
          };
          if (ev.usage) {
            payload.usage = {
              prompt_tokens: ev.usage.inputTokens ?? 0,
              completion_tokens: ev.usage.outputTokens ?? 0,
              total_tokens: (ev.usage.inputTokens ?? 0) + (ev.usage.outputTokens ?? 0),
            };
          }
          controller.enqueue(formatSseFrame(JSON.stringify(payload)));
          return;
        }
        if (ev.type === "message_stop") {
          controller.enqueue(formatSseFrame("[DONE]"));
          return;
        }
        if (ev.type === "error") {
          controller.enqueue(
            formatSseFrame(JSON.stringify({ error: { message: ev.error, code: ev.code ?? "stream_error" } })),
          );
        }
      },
    }),
  );
}
