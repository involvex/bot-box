/** Thin Worker HTTP client for the botbox CLI. */

/** Narrower than `typeof fetch` so tests can inject mocks without Bun's `preconnect`. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type HttpClient = {
  workerUrl: string;
  fetch: FetchLike;
  operatorToken?: string;
};

export class CliHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(
      typeof body === "object" && body && "error" in body
        ? String((body as { error: unknown }).error)
        : `http_${status}`,
    );
  }
}

/** Marketplace submit/approve/reject are the only routes that require the operator token. */
export function needsOperatorToken(method: string, path: string): boolean {
  const pathname = path.split("?")[0] ?? path;
  if (method === "POST" && pathname === "/v1/marketplace/submissions") return true;
  return (
    method === "POST" && /^\/v1\/marketplace\/submissions\/[^/]+\/(approve|reject)$/.test(pathname)
  );
}

export async function api<T = unknown>(
  client: HttpClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (client.operatorToken && needsOperatorToken(method, path)) {
    headers.authorization = `Bearer ${client.operatorToken}`;
  }
  const res = await client.fetch(`${client.workerUrl}${path}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = text;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  } else {
    data = null;
  }
  if (!res.ok) throw new CliHttpError(res.status, data);
  return { status: res.status, data: data as T };
}

/** Read SSE `data:` lines as JSON until the stream ends. */
export async function readSseJson(
  client: HttpClient,
  path: string,
  body: unknown,
  onEvent: (event: unknown) => void,
): Promise<void> {
  const res = await client.fetch(`${client.workerUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => res.statusText);
    throw new CliHttpError(res.status, text);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trimEnd();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        onEvent(JSON.parse(payload));
      } catch {
        onEvent(payload);
      }
    }
  }
}
