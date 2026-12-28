import { isCloudProviderSecretName, type BotBoxEvent } from "@botbox/protocol";
import { appendChatTurn } from "./chat-turns.ts";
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

/** Live fan-out for client SSE/WS and the outbound runner socket. */
export class SessionHub implements DurableObject {
  private clients = new Set<ClientSocket>();
  private runner: ClientSocket | null = null;
  private runnerId = "runner_default";
  private pendingRpc = new Map<string, PendingRpc>();
  private assistantBuffers = new Map<string, AssistantBuffer>();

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
      this.broadcast(event);
      return Response.json({ ok: true });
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

  broadcast(event: BotBoxEvent) {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      try {
        client.send(payload);
      } catch {
        this.clients.delete(client);
      }
    }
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
        appendChatTurn(this.env.DB, {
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
