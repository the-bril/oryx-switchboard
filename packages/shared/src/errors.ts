import type { UpstreamErrorCode } from "./types.js";

export class OryxError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly upstreamCode?: UpstreamErrorCode;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      retryable?: boolean;
      upstreamCode?: UpstreamErrorCode;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = "OryxError";
    this.status = opts.status ?? 500;
    this.code = opts.code ?? "INTERNAL_ERROR";
    this.retryable = opts.retryable ?? false;
    this.upstreamCode = opts.upstreamCode;
  }
}

export function categorizeUpstreamStatus(status: number): {
  code: UpstreamErrorCode;
  retryable: boolean;
  rotateAccount: boolean;
  cooldownSeconds: number;
} {
  switch (status) {
    case 400:
      return { code: "INVALID_ARGUMENT", retryable: false, rotateAccount: false, cooldownSeconds: 0 };
    case 401:
      return { code: "UNAUTHENTICATED", retryable: true, rotateAccount: true, cooldownSeconds: 300 };
    case 403:
      return { code: "PERMISSION_DENIED", retryable: true, rotateAccount: true, cooldownSeconds: 300 };
    case 404:
      return { code: "MODEL_NOT_FOUND", retryable: false, rotateAccount: false, cooldownSeconds: 0 };
    case 408:
      return { code: "TIMEOUT", retryable: true, rotateAccount: true, cooldownSeconds: 15 };
    case 429:
      return { code: "RESOURCE_EXHAUSTED", retryable: true, rotateAccount: true, cooldownSeconds: 60 };
    case 500:
      return { code: "INTERNAL", retryable: true, rotateAccount: true, cooldownSeconds: 20 };
    case 502:
      return { code: "BAD_GATEWAY", retryable: true, rotateAccount: true, cooldownSeconds: 15 };
    case 503:
      return { code: "UNAVAILABLE", retryable: true, rotateAccount: true, cooldownSeconds: 30 };
    case 504:
      return { code: "DEADLINE_EXCEEDED", retryable: true, rotateAccount: true, cooldownSeconds: 20 };
    default:
      return {
        code: status >= 500 ? "INTERNAL" : "INVALID_ARGUMENT",
        retryable: status >= 500,
        rotateAccount: status >= 500,
        cooldownSeconds: status >= 500 ? 15 : 0,
      };
  }
}

export function isPrivateOrBlockedHostname(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return true;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "169.254.169.254" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    return true;
  }
  return false;
}
