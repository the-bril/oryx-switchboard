export interface RawSseEvent {
  event?: string;
  data: string;
}

/**
 * Parses a byte stream of Server-Sent Events into structured RawSseEvent objects.
 * Handles split UTF-8 chunks, CRLF/LF line endings, and multi-line data fields.
 */
export function createSseParserStream(): TransformStream<Uint8Array, RawSseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flushEvent = (controller: TransformStreamDefaultController<RawSseEvent>) => {
    if (dataLines.length === 0 && !currentEvent) return;
    const data = dataLines.join("\n");
    controller.enqueue({ event: currentEvent, data });
    currentEvent = undefined;
    dataLines = [];
  };

  return new TransformStream<Uint8Array, RawSseEvent>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (line === "") {
          flushEvent(controller);
          continue;
        }
        if (line.startsWith(":")) continue; // SSE comment / keepalive
        const colonIdx = line.indexOf(":");
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
        if (value.startsWith(" ")) value = value.slice(1);

        if (field === "event") {
          currentEvent = value;
        } else if (field === "data") {
          dataLines.push(value);
        }
      }
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer.length > 0) {
        const line = buffer.replace(/\r$/, "");
        if (line.startsWith("data:")) {
          let val = line.slice(5);
          if (val.startsWith(" ")) val = val.slice(1);
          dataLines.push(val);
        }
      }
      flushEvent(controller);
    },
  });
}

export function formatSseFrame(data: string, event?: string): Uint8Array {
  const encoder = new TextEncoder();
  const prefix = event ? `event: ${event}\n` : "";
  return encoder.encode(`${prefix}data: ${data}\n\n`);
}
