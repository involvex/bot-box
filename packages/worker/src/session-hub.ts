import type { BotBoxEvent } from "@botbox/protocol";
import { persistFileMeta, runnerFramesForForward } from "./files.ts";

export type Env = {
  DB: D1Database;
  SESSION_HUB: DurableObjectNamespace;
  BOTBOX_ENV?: string;
  OPENAI_API_KEY?: string;
  KILO_API_KEY?: string;
  GEMINI_API_KEY?: string;
  XAI_API_KEY?: string;
  RUNNER_TOKEN?: string;
};

type ClientSocket = WebSocket;

/** Live fan-out for client SSE/WS and the outbound runner socket. */
export class SessionHub implements DurableObject {
  private clients = new Set<ClientSocket>();
  private runner: ClientSocket | null = null;
  private runnerId = "runner_default";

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
    return new Response("not found", { status: 404 });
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
    const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
    if (this.env.RUNNER_TOKEN && token !== this.env.RUNNER_TOKEN) {
      return new Response("unauthorized", { status: 401 });
    }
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
    this.broadcast({
      type: "runner_status",
      runnerId: this.runnerId,
      status: "connected",
    });
    server.addEventListener("message", (ev) => {
      try {
        const event = JSON.parse(String(ev.data)) as BotBoxEvent;
        if (event.type === "file_meta") {
          this.state.waitUntil(persistFileMeta(this.env.DB, event).catch(() => {}));
        }
        this.broadcast(event);
      } catch {
        /* ignore malformed runner frames */
      }
    });
    server.addEventListener("close", () => {
      if (this.runner === server) this.runner = null;
      this.broadcast({
        type: "runner_status",
        runnerId: this.runnerId,
        status: "disconnected",
      });
    });
    return new Response(null, { status: 101, webSocket: client });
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
}
