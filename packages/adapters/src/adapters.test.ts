import { describe, expect, it } from "vitest";
import {
  encodeAnthropicSseStream,
  encodeOpenAISseStream,
  fromAnthropicRequest,
  fromGeminiResponse,
  fromOpenAIRequest,
  parseAnthropicSseStream,
  parseGeminiSseStream,
  toAnthropicRequest,
  toAnthropicResponse,
  toGeminiRequest,
  toOpenAIRequest,
  toOpenAIResponse,
} from "./index.js";

async function collectText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

describe("@oryx/adapters bidirectional translators", () => {
  it("translates OpenAI request with tools & reasoning to Anthropic & Gemini", () => {
    const canonical = fromOpenAIRequest({
      model: "claude-sonnet-4",
      reasoning_effort: "medium",
      messages: [
        { role: "system", content: "You are a coding assistant." },
        { role: "user", content: "Read package.json" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object", properties: { path: { type: "string" } } },
          },
        },
      ],
      stream: true,
    });

    const anthropic = toAnthropicRequest(canonical);
    expect(anthropic.system).toBe("You are a coding assistant.");
    expect(anthropic.thinking).toEqual({ type: "enabled", budget_tokens: 8192 });
    expect((anthropic.tools as { name: string }[])[0]?.name).toBe("read_file");

    const gemini = toGeminiRequest(canonical);
    expect(gemini.systemInstruction).toEqual({ parts: [{ text: "You are a coding assistant." }] });
    expect((gemini.generationConfig as { thinkingConfig?: { thinkingBudget: number } }).thinkingConfig?.thinkingBudget).toBe(8192);
  });

  it("translates Anthropic request with tool_use & tool_result to OpenAI", () => {
    const canonical = fromAnthropicRequest({
      model: "gpt-4o",
      max_tokens: 2048,
      system: "Be concise.",
      messages: [
        { role: "user", content: "Check status" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "git_status", input: {} }],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "clean" }],
        },
      ],
    });

    const openai = toOpenAIRequest(canonical);
    const msgs = openai.messages as Record<string, unknown>[];
    expect(msgs[0]).toEqual({ role: "system", content: "Be concise." });
    expect(msgs[2]?.tool_calls).toBeDefined();
    expect(msgs[3]).toEqual({ role: "tool", tool_call_id: "toolu_1", content: "clean" });
  });

  it("translates Gemini response (including thinking + functionCall) to OpenAI & Anthropic", () => {
    const canonical = fromGeminiResponse(
      {
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: "Let me think..." },
                { text: "Calling tool now." },
                { functionCall: { name: "ls", args: { path: "." } } },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, thoughtsTokenCount: 5 },
      },
      "gemini-2.5-pro",
    );

    const openai = toOpenAIResponse(canonical);
    const msg = (openai.choices as { message: Record<string, unknown> }[])[0]!.message;
    expect(msg.reasoning_content).toBe("Let me think...");
    expect(msg.content).toBe("Calling tool now.");
    expect((msg.tool_calls as unknown[]).length).toBe(1);

    const anthropic = toAnthropicResponse(canonical);
    expect(anthropic.stop_reason).toBe("tool_use");
    expect((anthropic.content as { type: string }[]).map((c) => c.type)).toEqual([
      "thinking",
      "text",
      "tool_use",
    ]);
  });

  it("streams Anthropic SSE -> OpenAI SSE preserving thinking and text", async () => {
    const encoder = new TextEncoder();
    const raw = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_1", model: "claude-sonnet-4", usage: { input_tokens: 10 } } })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(
            `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello!" } })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(
            `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`),
        );
        controller.close();
      },
    });

    const out = await collectText(encodeOpenAISseStream(parseAnthropicSseStream(raw)));
    expect(out).toContain('"reasoning_content":"hmm"');
    expect(out).toContain('"content":"Hello!"');
    expect(out).toContain("data: [DONE]");
  });

  it("streams Antigravity/Gemini SSE -> Anthropic SSE", async () => {
    const encoder = new TextEncoder();
    const raw = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ text: "Hi from Antigravity" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 } } })}\n\n`,
          ),
        );
        controller.close();
      },
    });

    const out = await collectText(
      encodeAnthropicSseStream(parseGeminiSseStream(raw, "claude-sonnet-4-5")),
    );
    expect(out).toContain("event: message_start");
    expect(out).toContain("Hi from Antigravity");
    expect(out).toContain("event: message_stop");
  });

  it("sanitizes unsupported JSON Schema keywords from OpenCode tools for Gemini/Antigravity", () => {
    const canonical = fromOpenAIRequest({
      model: "antigravity/gemini-4-hydrogen-sonar",
      messages: [{ role: "user", content: "hi" }],
      tools: [
        {
          type: "function",
          function: {
            name: "read",
            description: "Read file",
            parameters: {
              $schema: "https://json-schema.org/draft/2020-12/schema",
              type: "object",
              additionalProperties: false,
              properties: {
                offset: { type: "integer", exclusiveMinimum: 0 },
                mode: { anyOf: [{ type: "string" }, { type: "null" }] },
              },
              required: ["offset", "ghostField"],
            },
          },
        },
        {
          type: "function",
          function: {
            name: "noop",
            description: "Empty schema",
            parameters: { type: "object", properties: {}, additionalProperties: false },
          },
        },
      ],
    });

    const gemini = toGeminiRequest(canonical);
    const decls = (gemini.tools as { functionDeclarations: { parameters: Record<string, unknown> }[] }[])[0]!
      .functionDeclarations;
    const p0 = decls[0]!.parameters;
    expect(p0.$schema).toBeUndefined();
    expect(p0.additionalProperties).toBeUndefined();
    expect(p0.required).toEqual(["offset"]);
    expect((p0.properties as Record<string, Record<string, unknown>>).offset?.exclusiveMinimum).toBeUndefined();
    expect((p0.properties as Record<string, Record<string, unknown>>).mode?.type).toBe("string");

    const p1 = decls[1]!.parameters;
    expect(Object.keys(p1.properties as object)).toEqual(["reason"]);
  });
});
