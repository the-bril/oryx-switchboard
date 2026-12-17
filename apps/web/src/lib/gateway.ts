export const GATEWAY_URL =
  process.env.NEXT_PUBLIC_GATEWAY_URL?.replace(/\/+$/, "") || "";

export function getDisplayGatewayUrl(): string {
  if (GATEWAY_URL) return GATEWAY_URL;
  if (typeof window !== "undefined") return window.location.origin;
  return "";
}

const TOKEN_STORAGE_KEY = "oryx_admin_session_token";

export function getSessionToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setSessionToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export async function gatewayFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = getSessionToken();
  const headers = new Headers(init.headers);
  if (!headers.has("content-type") && init.body) {
    headers.set("content-type", "application/json");
  }
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${GATEWAY_URL}${path}`, {
    ...init,
    headers,
  });

  if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/auth/")) {
    setSessionToken(null);
    window.location.href = "/login";
    throw new Error("Session expired");
  }

  const data = (await res.json().catch(() => ({}))) as T & {
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(data?.error?.message || `Gateway error (${res.status})`);
  }

  return data;
}
