import type { BotBoxEvent, ChatMessage } from "@botbox/protocol";

export type OpenCodeApproval = "ask" | "allow";

/** OpenCode server root. Preset base URLs often end in `/v1` for the chat gateway. */
export function openCodeServerRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const [a, b, c, d] = match.slice(1, 5).map((part) => Number(part));
  if ([a, b, c, d].some((octet) => octet > 255)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isAllowedOpenCodeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.startsWith("169.254.") || host === "0.0.0.0") return false;
  return isPrivateIpv4(host);
}

/** Reject untrusted hosts before the runner calls local OpenCode. */
export function trustedOpenCodeOrigin(baseUrl: string): string {
  const stripped = openCodeServerRoot(baseUrl.trim());
  if (!stripped) throw new Error("invalid opencode base url");
  let parsed: URL;
  try {
    parsed = new URL(stripped);
  } catch {
    throw new Error("invalid opencode base url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("invalid opencode base url");
  }
  if (parsed.username || parsed.password) throw new Error("invalid opencode base url");
  if (!isAllowedOpenCodeHost(parsed.hostname)) throw new Error("invalid opencode base url");
  return parsed.origin;
}

function openCodeEndpoint(origin: string, pathname: string, params?: Record<string, string>): URL {
  const url = new URL(pathname, origin);
  if (url.origin !== origin) throw new Error("invalid opencode path");
  if (params) {
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  }
  return url;
}

export function latestUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && message.role === "user" && message.content.trim()) return message.content;
  }
  return "";
}

type BusEvent = {
  type?: string;
  sessionID?: string;
  properties?: Record<string, unknown>;
};

export type InterpretedOpenCodeEvent = {
  events: BotBoxEvent[];
  terminal: boolean;
  permissionRequestId?: string;
};

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(source: Record<string, unknown> | null, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Map one OpenCode `/api/event` payload onto Bot-Box events for a single session. */
export function interpretOpenCodeEvent(
  raw: unknown,
  ctx: { sessionId: string; agentId: string; openCodeSessionId: string },
): InterpretedOpenCodeEvent {
  const event = record(raw) as BusEvent | null;
  const props = record(event?.properties);
  const eventSession = str(props, "sessionID") ?? str(event, "sessionID");
  if (!event || !eventSession || eventSession !== ctx.openCodeSessionId) {
    return { events: [], terminal: false };
  }

  const type = event.type ?? "";
  if (type === "session.text.delta") {
    const text = str(props, "delta") ?? str(props, "text") ?? "";
    if (!text) return { events: [], terminal: false };
    return {
      events: [{ type: "delta", sessionId: ctx.sessionId, agentId: ctx.agentId, text }],
      terminal: false,
    };
  }

  if (type === "session.tool.called") {
    const input = props?.input ?? props?.arguments ?? {};
    return {
      events: [
        {
          type: "tool_call",
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          callId: str(props, "callID") ?? str(props, "callId") ?? "call",
          name: str(props, "name") ?? str(props, "tool") ?? "tool",
          argumentsJson: JSON.stringify(input),
        },
      ],
      terminal: false,
    };
  }

  if (type === "permission.asked") {
    const requestId = str(props, "id") ?? str(props, "requestID");
    return {
      events: [
        {
          type: "queue_status",
          taskId: requestId ?? "permission",
          agentId: ctx.agentId,
          status: "pending",
          detail: str(props, "permission") ?? str(props, "title") ?? "permission",
        },
      ],
      terminal: false,
      permissionRequestId: requestId,
    };
  }

  if (type === "session.execution.completed") {
    return {
      events: [
        {
          type: "done",
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          finishReason: "stop",
        },
      ],
      terminal: true,
    };
  }

  if (type === "session.execution.failed") {
    return {
      events: [
        {
          type: "error",
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          code: "opencode_failed",
          message: str(props, "message") ?? str(props, "error") ?? "opencode run failed",
        },
        {
          type: "done",
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          finishReason: "error",
        },
      ],
      terminal: true,
    };
  }

  return { events: [], terminal: false };
}

async function gzipJson(value: unknown): Promise<Uint8Array> {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function authHeaders(password: string | undefined, extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  if (password) headers.set("authorization", `Basic ${btoa(`opencode:${password}`)}`);
  return headers;
}

async function postJson(
  fetchImpl: typeof fetch,
  url: URL,
  password: string | undefined,
  payload: unknown,
): Promise<Response> {
  const body = await gzipJson(payload);
  return fetchImpl(url, {
    method: "POST",
    headers: authHeaders(password, {
      "content-type": "application/json",
      "content-encoding": "gzip",
    }),
    body,
  });
}

/**
 * Drive OpenCode as a workspace agent: one session per directory, prompt the
 * latest user text, and translate `/api/event` into Bot-Box events.
 * `allow` replies to permission prompts with `once`. `ask` only reports them.
 */
export async function streamOpenCodeWorkspace(opts: {
  baseUrl: string;
  password?: string;
  directory: string;
  messages: ChatMessage[];
  sessionId: string;
  agentId: string;
  sessions: Map<string, string>;
  approvalMode: OpenCodeApproval;
  fetchImpl?: typeof fetch;
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
}): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const text = latestUserText(opts.messages);
  if (!text) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "empty_prompt",
      message: "workspace agent needs a user message",
    });
    return;
  }

  let origin: string;
  try {
    origin = trustedOpenCodeOrigin(opts.baseUrl);
  } catch {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "invalid_base_url",
      message: "opencode base url must target loopback or a private LAN host",
    });
    return;
  }

  let openCodeSessionId = opts.sessions.get(opts.directory);
  if (!openCodeSessionId) {
    const created = await postJson(fetchImpl, openCodeEndpoint(origin, "/api/session"), opts.password, {
      title: opts.agentId,
      location: { directory: opts.directory },
    });
    if (!created.ok) {
      await opts.onEvent({
        type: "error",
        sessionId: opts.sessionId,
        agentId: opts.agentId,
        code: `http_${created.status}`,
        message: `opencode session failed (${created.status})`,
      });
      return;
    }
    const payload = (await created.json()) as { data?: { id?: string }; id?: string };
    openCodeSessionId = payload.data?.id || payload.id;
    if (!openCodeSessionId) {
      await opts.onEvent({
        type: "error",
        sessionId: opts.sessionId,
        agentId: opts.agentId,
        code: "invalid_session",
        message: "opencode session response had no id",
      });
      return;
    }
    opts.sessions.set(opts.directory, openCodeSessionId);
  }

  const eventUrl = openCodeEndpoint(origin, "/api/event", {
    types: [
      "session.text.delta",
      "session.tool.called",
      "session.execution.completed",
      "session.execution.failed",
      "permission.asked",
    ].join(","),
  });
  const eventResponsePromise = fetchImpl(eventUrl, {
    headers: authHeaders(opts.password, { accept: "text/event-stream" }),
  });

  const prompted = await postJson(
    fetchImpl,
    openCodeEndpoint(origin, `/api/session/${openCodeSessionId}/prompt`),
    opts.password,
    { text },
  );
  if (!prompted.ok) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: `http_${prompted.status}`,
      message: `opencode prompt failed (${prompted.status})`,
    });
    const pending = await eventResponsePromise.catch(() => null);
    await pending?.body?.cancel().catch(() => {});
    return;
  }

  const eventResponse = await eventResponsePromise;
  if (!eventResponse.ok || !eventResponse.body) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: `http_${eventResponse.status}`,
      message: `opencode events failed (${eventResponse.status})`,
    });
    return;
  }

  const reader = eventResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminal = false;
  const ctx = {
    sessionId: opts.sessionId,
    agentId: opts.agentId,
    openCodeSessionId,
  };

  while (!terminal) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const interpreted = interpretOpenCodeEvent(parsed, ctx);
      if (interpreted.permissionRequestId && opts.approvalMode === "allow") {
        const reply = await postJson(
          fetchImpl,
          openCodeEndpoint(
            origin,
            `/api/session/${openCodeSessionId}/permission/${interpreted.permissionRequestId}/reply`,
          ),
          opts.password,
          { decision: "once" },
        );
        if (!reply.ok) {
          await opts.onEvent({
            type: "error",
            sessionId: opts.sessionId,
            agentId: opts.agentId,
            code: `http_${reply.status}`,
            message: `opencode permission reply failed (${reply.status})`,
          });
        }
      }
      for (const event of interpreted.events) await opts.onEvent(event);
      if (interpreted.terminal) {
        terminal = true;
        break;
      }
    }
  }

  await reader.cancel().catch(() => {});
  if (!terminal) {
    await opts.onEvent({
      type: "done",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      finishReason: "stop",
    });
  }
}
