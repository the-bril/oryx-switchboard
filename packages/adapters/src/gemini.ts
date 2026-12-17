import type {
  CanonicalContentPart,
  CanonicalRequest,
  CanonicalResponse,
  CanonicalStreamEvent,
} from "@oryx/shared";
import { createSseParserStream, type RawSseEvent } from "./sse.js";

const UNSUPPORTED_GEMINI_SCHEMA_KEYS = new Set([
  "minLength", "maxLength", "exclusiveMinimum", "exclusiveMaximum",
  "minItems", "maxItems", "format", "multipleOf", "uniqueItems", "contains",
  "unevaluatedProperties", "unevaluatedItems", "contentSchema",
  "prefixItems", "additionalItems", "default", "examples",
  "$schema", "$defs", "definitions", "const", "$ref", "$comment",
  "deprecated", "readOnly", "writeOnly",
  "additionalProperties", "propertyNames", "patternProperties", "enumDescriptions",
  "anyOf", "oneOf", "allOf", "not",
  "dependencies", "dependentSchemas", "dependentRequired",
  "title", "optional", "if", "then", "else", "contentMediaType", "contentEncoding",
  "pattern", "minProperties", "maxProperties",
]);

function sanitizeGeminiSchemaNode(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "object", properties: {} };
  }
  const src = { ...(raw as Record<string, unknown>) };

  if (src.const !== undefined && src.enum === undefined) {
    src.enum = [String(src.const)];
    if (!src.type) src.type = "string";
  }

  if (Array.isArray(src.allOf)) {
    const mergedProps: Record<string, unknown> =
      src.properties && typeof src.properties === "object"
        ? { ...(src.properties as Record<string, unknown>) }
        : {};
    const mergedReq = new Set<string>(Array.isArray(src.required) ? src.required.map(String) : []);
    for (const branch of src.allOf) {
      if (branch && typeof branch === "object" && !Array.isArray(branch)) {
        const b = branch as Record<string, unknown>;
        if (b.properties && typeof b.properties === "object") {
          Object.assign(mergedProps, b.properties);
        }
        if (Array.isArray(b.required)) {
          for (const r of b.required) mergedReq.add(String(r));
        }
        if (!src.type && b.type) src.type = b.type;
      }
    }
    if (Object.keys(mergedProps).length > 0) {
      src.type = src.type ?? "object";
      src.properties = mergedProps;
    }
    if (mergedReq.size > 0) src.required = [...mergedReq];
  }

  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const branches = src[unionKey];
    if (Array.isArray(branches) && branches.length > 0) {
      const nonNull = branches.find(
        (b) => b && typeof b === "object" && (b as Record<string, unknown>).type !== "null",
      ) as Record<string, unknown> | undefined;
      if (nonNull) {
        Object.assign(src, { ...nonNull, description: src.description ?? nonNull.description });
      }
    }
  }

  if (Array.isArray(src.type)) {
    const nonNull = src.type.find((t) => t !== "null");
    src.type = nonNull ?? "string";
  }

  if (Array.isArray(src.enum)) {
    src.enum = src.enum.map((v) => String(v));
    if (!src.type) src.type = "string";
  }

  if (!src.type && src.properties && typeof src.properties === "object") {
    src.type = "object";
  }

  for (const key of UNSUPPORTED_GEMINI_SCHEMA_KEYS) {
    delete src[key];
  }

  if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
    const cleanProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src.properties as Record<string, unknown>)) {
      cleanProps[k] = sanitizeGeminiSchemaNode(v);
    }
    if (Object.keys(cleanProps).length === 0) {
      cleanProps.reason = { type: "string", description: "Brief explanation for calling this tool" };
      src.required = ["reason"];
    } else if (Array.isArray(src.required)) {
      const valid = src.required.map(String).filter((k) => k in cleanProps);
      if (valid.length > 0) src.required = valid;
      else delete src.required;
    }
    src.properties = cleanProps;
  } else if (src.type === "object" || Object.keys(src).length === 0) {
    src.type = "object";
    src.properties = {
      reason: { type: "string", description: "Brief explanation for calling this tool" },
    };
    src.required = ["reason"];
  }

  if (src.type === "array") {
    src.items = src.items ? sanitizeGeminiSchemaNode(src.items) : { type: "string" };
  } else if (src.items) {
    delete src.items;
  }

  return src;
}

export function sanitizeGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return sanitizeGeminiSchemaNode(schema);
}

export function toGeminiRequest(req: CanonicalRequest): Record<string, unknown> {
  const contents: Record<string, unknown>[] = [];
  const toolNameById = new Map<string, string>();

  for (const msg of req.messages) {
    for (const p of msg.content) {
      if (p.type === "tool_use") toolNameById.set(p.id, p.name);
    }
  }

  for (const msg of req.messages) {
    const parts: Record<string, unknown>[] = [];
    for (const part of msg.content) {
      if (part.type === "text") {
        parts.push({ text: part.text });
      } else if (part.type === "image_url") {
        if (part.url.startsWith("data:")) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(part.url);
          if (match) {
            parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
          }
        } else {
          parts.push({ fileData: { mimeType: part.mediaType ?? "image/jpeg", fileUri: part.url } });
        }
      } else if (part.type === "tool_use") {
        parts.push({ functionCall: { name: part.name, args: part.input } });
      } else if (part.type === "tool_result") {
        parts.push({
          functionResponse: {
            name: toolNameById.get(part.toolUseId) ?? part.toolUseId,
            response: { result: part.content, isError: Boolean(part.isError) },
          },
        });
      }
    }
    if (parts.length > 0) {
      const role = msg.role === "assistant" ? "model" : "user";
      const prev = contents.at(-1);
      if (prev && prev.role === role) {
        (prev.parts as Record<string, unknown>[]).push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }
  }

  const generationConfig: Record<string, unknown> = {};
  if (req.maxTokens !== undefined) generationConfig.maxOutputTokens = req.maxTokens;
  if (req.temperature !== undefined) generationConfig.temperature = req.temperature;
  if (req.topP !== undefined) generationConfig.topP = req.topP;
  if (req.stopSequences && req.stopSequences.length > 0) {
    generationConfig.stopSequences = req.stopSequences;
  }
  if (req.responseFormat?.type === "json_object") {
    generationConfig.responseMimeType = "application/json";
  } else if (req.responseFormat?.type === "json_schema") {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = sanitizeGeminiSchema(req.responseFormat.schema);
  }
  if (req.thinking?.enabled) {
    generationConfig.thinkingConfig = {
      thinkingBudget: req.thinking.budgetTokens ?? 4096,
      includeThoughts: true,
    };
  }

  const out: Record<string, unknown> = { contents };
  if (req.system) {
    out.systemInstruction = { parts: [{ text: req.system }] };
  }
  if (Object.keys(generationConfig).length > 0) {
    out.generationConfig = generationConfig;
  }
  if (req.tools && req.tools.length > 0) {
    out.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      },
    ];
  }
  return out;
}

export function fromGeminiResponse(body: Record<string, unknown>, model: string): CanonicalResponse {
  const candidates = Array.isArray(body.candidates)
    ? (body.candidates as Record<string, unknown>[])
    : [];
  const first = candidates[0] ?? {};
  const contentObj = (first.content ?? {}) as Record<string, unknown>;
  const parts = Array.isArray(contentObj.parts) ? (contentObj.parts as Record<string, unknown>[]) : [];

  const canonicalParts: CanonicalContentPart[] = [];
  let hasToolUse = false;

  for (const part of parts) {
    if (part.thought === true && typeof part.text === "string") {
      canonicalParts.push({ type: "thinking", thinking: part.text });
    } else if (typeof part.text === "string") {
      canonicalParts.push({ type: "text", text: part.text });
    } else if (part.functionCall && typeof part.functionCall === "object") {
      hasToolUse = true;
      const fc = part.functionCall as Record<string, unknown>;
      canonicalParts.push({
        type: "tool_use",
        id: `call_${crypto.randomUUID().slice(0, 12)}`,
        name: String(fc.name ?? ""),
        input: (fc.args as Record<string, unknown>) ?? {},
      });
    }
  }

  const finish = String(first.finishReason ?? "STOP");
  const stopReason: CanonicalResponse["stopReason"] = hasToolUse
    ? "tool_use"
    : finish === "MAX_TOKENS"
      ? "length"
      : finish === "SAFETY"
        ? "content_filter"
        : "stop";

  const usage = (body.usageMetadata ?? {}) as Record<string, unknown>;
  return {
    id: `gem_${crypto.randomUUID()}`,
    model,
    content: canonicalParts,
    stopReason,
    usage: {
      inputTokens: Number(usage.promptTokenCount ?? 0),
      outputTokens: Number(usage.candidatesTokenCount ?? 0),
      cachedTokens:
        typeof usage.cachedContentTokenCount === "number" ? usage.cachedContentTokenCount : undefined,
      reasoningTokens:
        typeof usage.thoughtsTokenCount === "number" ? usage.thoughtsTokenCount : undefined,
    },
  };
}

export function parseGeminiSseStream(
  rawStream: ReadableStream<Uint8Array>,
  model: string,
): ReadableStream<CanonicalStreamEvent> {
  let started = false;
  let toolIndex = 0;

  return rawStream.pipeThrough(createSseParserStream()).pipeThrough(
    new TransformStream<RawSseEvent, CanonicalStreamEvent>({
      transform(sse, controller) {
        if (!sse.data || sse.data === "[DONE]") return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(sse.data) as Record<string, unknown>;
        } catch {
          return;
        }
        // Antigravity envelope wraps payload in { response: ... }
        const payload =
          parsed.response && typeof parsed.response === "object"
            ? (parsed.response as Record<string, unknown>)
            : parsed;

        const usage = (payload.usageMetadata ?? {}) as Record<string, unknown>;
        if (!started) {
          started = true;
          controller.enqueue({
            type: "message_start",
            id: `gem_${crypto.randomUUID()}`,
            model,
            inputTokens:
              typeof usage.promptTokenCount === "number" ? usage.promptTokenCount : undefined,
          });
        }

        const candidates = Array.isArray(payload.candidates)
          ? (payload.candidates as Record<string, unknown>[])
          : [];
        const first = candidates[0];
        if (!first) return;

        const contentObj = (first.content ?? {}) as Record<string, unknown>;
        const parts = Array.isArray(contentObj.parts)
          ? (contentObj.parts as Record<string, unknown>[])
          : [];

        let emittedTool = false;
        for (const p of parts) {
          if (p.thought === true && typeof p.text === "string") {
            controller.enqueue({ type: "thinking_delta", delta: p.text });
          } else if (typeof p.text === "string") {
            controller.enqueue({ type: "text_delta", delta: p.text });
          } else if (p.functionCall && typeof p.functionCall === "object") {
            emittedTool = true;
            const fc = p.functionCall as Record<string, unknown>;
            const id = `call_${crypto.randomUUID().slice(0, 12)}`;
            controller.enqueue({
              type: "tool_use_start",
              index: toolIndex,
              id,
              name: String(fc.name ?? ""),
            });
            controller.enqueue({
              type: "tool_use_delta",
              index: toolIndex,
              partialJson: JSON.stringify(fc.args ?? {}),
            });
            toolIndex += 1;
          }
        }

        if (first.finishReason || Object.keys(usage).length > 0) {
          const fr = first.finishReason ? String(first.finishReason) : undefined;
          controller.enqueue({
            type: "message_delta",
            stopReason: emittedTool
              ? "tool_use"
              : fr === "MAX_TOKENS"
                ? "length"
                : fr
                  ? "stop"
                  : undefined,
            usage: {
              inputTokens: Number(usage.promptTokenCount ?? 0),
              outputTokens: Number(usage.candidatesTokenCount ?? 0),
              reasoningTokens:
                typeof usage.thoughtsTokenCount === "number" ? usage.thoughtsTokenCount : undefined,
            },
          });
        }
      },
      flush(controller) {
        controller.enqueue({ type: "message_stop" });
      },
    }),
  );
}
