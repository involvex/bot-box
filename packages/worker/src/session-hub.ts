import { isCloudProviderSecretName, type BotBoxEvent } from "@botbox/protocol";
import { appendChatTurnUnlessDuplicate } from "./chat-turns.ts";
import {
  eventSessionId,
  eventsAfter,
  formatSse,
  sessionSettled,
  trimEventLog,
  type LoggedEvent,
} from "./event-log.ts";
import { persistFileMeta, runnerFramesForForward } from "./files.ts";
import { persistQueueStatus } from "./queues.ts";

export type Env = {
  DB: D1Database;
  SESSION_HUB: DurableObjectNamespace;
  BOTBOX_ENV?: string;
  OPENAI_API_KEY?: string;
  KILO_API_KEY?: string;
  GEMINI_API_KEY?: string;
  XAI_API_KEY?: string;
  CUSTOM_API_KEY?: string;
  RUNNER_TOKEN?: string;
  BOTBOX_OPERATOR_TOKEN?: string;
};

type ClientSocket = WebSocket;

type PendingRpc = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type AssistantBuffer = {
  agentId: string;
  teamId: string;
  text: string;
};

type ResumeWaiter = {
  sessionId: string;
  after: number;
  enqueue: (chunk: Uint8Array) => void;
  close: () => void;
};

const RESUME_WAIT_MS = 45_000;

/** Live fan-out for client SSE/WS and the outbound runner socket. */
export class SessionHub implements DurableObject {
  private clients = new Set<ClientSocket>();
  private runner: ClientSocket | null = null;
  private runnerId = "runner_default";
  private pendingRpc = new Map<string, PendingRpc>();
  private assistantBuffers = new Map<string, AssistantBuffer>();
  private nextEventId = 1;
  private eventLog: LoggedEvent[] = [];
  private resumeWaiters = new Set<ResumeWaiter>();

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws/client") {
      return this.acceptClient(request);
    }
    if (url.pathname === "/ws/runner") {
      return this.acceptRunner(request);
    }
    if (url.pathname === "/broadcast" && request.method === "POST") {
      const event = (await request.json()) as BotBoxEvent;
      this.persistQueueEvent(event);
      const eventId = this.broadcast(event);
      return Response.json({ ok: true, eventId });
    }
    if (url.pathname === "/chat/resume") {
      return this.resumeChat(request);
    }
    if (url.pathname === "/runner/status") {
      return Response.json({
        type: "runner_status",
        runnerId: this.runnerId,
        status: this.runner ? "connected" : "disconnected",
      } satisfies BotBoxEvent);
    }
    if (url.pathname === "/runner/disconnect" && request.method === "POST") {
      const reason = url.searchParams.get("reason")?.trim() || "disconnected";
      if (this.runner) {
        try {
          this.runner.close(4001, reason);
        } catch {
          /* already closed */
        }
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/runner/forward" && request.method === "POST") {
      if (!this.runner) {
        return Response.json({ error: "runner_disconnected" }, { status: 503 });
      }
      const payload = await request.text();
      const frames = runnerFramesForForward(payload);
      if (frames.length === 0) {
        return Response.json({ error: "empty_transfer" }, { status: 400 });
      }
      if (frames.some((frame) => frame.length > 900_000)) {
        return Response.json({ error: "frame_too_large" }, { status: 400 });
      }
      for (const frame of frames) this.runner.send(frame);
      return Response.json({ ok: true });
    }
    if (url.pathname === "/runner/rpc" && request.method === "POST") {
      return this.runnerRpc(request);
    }
    if (url.pathname === "/provider-secrets" && request.method === "GET") {
      const values =
        (await this.state.storage.get<Record<string, string>>("providerSecrets")) ?? {};
      return Response.json({ values });
    }
    if (url.pathname === "/provider-secrets" && request.method === "PUT") {
      let body: { name?: unknown; value?: unknown };
      try {
        body = (await request.json()) as { name?: unknown; value?: unknown };
      } catch {
        return Response.json({ error: "invalid_json" }, { status: 400 });
      }
      if (typeof body.name !== "string" || typeof body.value !== "string" || !body.value.trim()) {
        return Response.json({ error: "invalid_secret" }, { status: 400 });
      }
      if (!isCloudProviderSecretName(body.name)) {
        return Response.json({ error: "rejected_secret" }, { status: 400 });
      }
      const values =
        (await this.state.storage.get<Record<string, string>>("providerSecrets")) ?? {};
      values[body.name] = body.value;
      await this.state.storage.put("providerSecrets", values);
      return Response.json({ ok: true, name: body.name, set: true });
    }
    return new Response("not found", { status: 404 });
  }

  private async runnerRpc(request: Request): Promise<Response> {
    if (!this.runner) {
      return Response.json({ error: "runner_disconnected" }, { status: 503 });
    }
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
    if (!body.kind || typeof body.kind !== "string") {
      return Response.json({ error: "kind_required" }, { status: 400 });
    }
    const requestId = crypto.randomUUID();
    const frame = JSON.stringify({ ...body, requestId });
    if (frame.length > 900_000) {
      return Response.json({ error: "frame_too_large" }, { status: 400 });
    }

    const result = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(requestId);
        reject(new Error("rpc_timeout"));
      }, 15_000);
      this.pendingRpc.set(requestId, { resolve, reject, timer });
      try {
        this.runner!.send(frame);
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(requestId);
        reject(err instanceof Error ? err : new Error("runner_send_failed"));
      }
    }).catch((err: Error) => ({ ok: false, error: err.message }));

    if (result.error === "rpc_timeout" || result.error === "runner_send_failed") {
      return Response.json({ error: "runner_unavailable" }, { status: 503 });
    }
    return Response.json(result);
  }

  private acceptClient(request: Request): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    this.clients.add(server);
    server.addEventListener("close", () => this.clients.delete(server));
    server.addEventListener("error", () => this.clients.delete(server));
    return new Response(null, { status: 101, webSocket: client });
  }

  private acceptRunner(request: Request): Response {
    // Join-token auth is enforced on the Worker `/v1/runner/ws` edge before upgrade.
    const runnerId = request.headers.get("x-botbox-runner-id")?.trim() || "runner_default";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    server.accept();
    if (this.runner) {
      try {
        this.runner.close(1000, "replaced");
      } catch {
        /* ignore */
      }
    }
    this.runner = server;
    this.runnerId = runnerId;
    this.broadcast({
      type: "runner_status",
      runnerId: this.runnerId,
      status: "connected",
    });
    server.addEventListener("message", (ev) => {
      try {
        const raw = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (raw.type === "rpc_result" && typeof raw.requestId === "string") {
          const pending = this.pendingRpc.get(raw.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRpc.delete(raw.requestId);
            pending.resolve(raw);
          }
          return;
        }
        const event = raw as BotBoxEvent;
        if (event.type === "file_meta") {
          this.state.waitUntil(persistFileMeta(this.env.DB, event).catch(() => {}));
        }
        this.persistQueueEvent(event);
        this.trackAssistantTurn(event);
        this.broadcast(event);
      } catch {
        /* ignore malformed runner frames */
      }
    });
    server.addEventListener("close", () => {
      if (this.runner === server) this.runner = null;
      for (const [id, pending] of this.pendingRpc) {
        clearTimeout(pending.timer);
        pending.reject(new Error("runner_disconnected"));
        this.pendingRpc.delete(id);
      }
      this.broadcast({
        type: "runner_status",
        runnerId: this.runnerId,
        status: "disconnected",
      });
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  private persistQueueEvent(event: BotBoxEvent) {
    if (event.type !== "queue_status") return;
    const teamId = this.state.id.name?.trim() || "global";
    this.state.waitUntil(persistQueueStatus(this.env.DB, event, teamId).catch(() => {}));
  }

  broadcast(event: BotBoxEvent): number {
    const id = this.nextEventId++;
    this.eventLog.push({ id, sessionId: eventSessionId(event), event });
    trimEventLog(this.eventLog);
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      try {
        client.send(payload);
      } catch {
        this.clients.delete(client);
      }
    }
    const sessionId = eventSessionId(event);
    if (sessionId) {
      const chunk = new TextEncoder().encode(formatSse(id, event));
      for (const waiter of this.resumeWaiters) {
        if (waiter.sessionId !== sessionId || id <= waiter.after) continue;
        try {
          waiter.enqueue(chunk);
        } catch {
          this.resumeWaiters.delete(waiter);
          continue;
        }
        if (event.type === "done" || event.type === "error") {
          this.resumeWaiters.delete(waiter);
          waiter.close();
        }
      }
    }
    return id;
  }

  private resumeChat(request: Request): Response {
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
    const afterRaw = Number(url.searchParams.get("after") ?? 0);
    const after = Number.isFinite(afterRaw) && afterRaw > 0 ? Math.floor(afterRaw) : 0;
    if (!sessionId) {
      return Response.json({ error: "session_id_required" }, { status: 400 });
    }
    const encoder = new TextEncoder();
    let closed = false;
    let waiter: ResumeWaiter | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const close = () => {
          if (closed) return;
          closed = true;
          if (waiter) this.resumeWaiters.delete(waiter);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        for (const row of eventsAfter(this.eventLog, after, sessionId)) {
          if (closed) return;
          controller.enqueue(encoder.encode(formatSse(row.id, row.event)));
          if (row.event.type === "done" || row.event.type === "error") {
            close();
            return;
          }
        }
        if (sessionSettled(this.eventLog, sessionId)) {
          close();
          return;
        }
        waiter = {
          sessionId,
          after,
          enqueue: (chunk) => {
            if (!closed) controller.enqueue(chunk);
          },
          close,
        };
        this.resumeWaiters.add(waiter);
        setTimeout(() => close(), RESUME_WAIT_MS);
      },
      cancel: () => {
        closed = true;
        if (waiter) this.resumeWaiters.delete(waiter);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  }

  private trackAssistantTurn(event: BotBoxEvent) {
    if (event.type === "delta") {
      const sessionId = event.sessionId;
      if (!sessionId) return;
      const existing = this.assistantBuffers.get(sessionId);
      if (existing) {
        existing.text += event.text ?? "";
        return;
      }
      this.assistantBuffers.set(sessionId, {
        agentId: event.agentId,
        teamId: "global",
        text: event.text ?? "",
      });
      return;
    }
    if (event.type === "done") {
      const sessionId = event.sessionId;
      const buf = sessionId ? this.assistantBuffers.get(sessionId) : undefined;
      if (sessionId) this.assistantBuffers.delete(sessionId);
      if (!sessionId || !buf?.text) return;
      this.state.waitUntil(
        appendChatTurnUnlessDuplicate(this.env.DB, {
          sessionId,
          agentId: buf.agentId || event.agentId,
          teamId: buf.teamId,
          role: "assistant",
          content: buf.text,
        }).catch(() => {}),
      );
      return;
    }
    if (event.type === "error") {
      const sessionId = event.sessionId;
      if (sessionId) this.assistantBuffers.delete(sessionId);
    }
  }
}
