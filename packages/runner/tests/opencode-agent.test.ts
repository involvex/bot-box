import { describe, expect, test } from "bun:test";
import type { BotBoxEvent } from "@botbox/protocol";
import {
  interpretOpenCodeEvent,
  latestUserText,
  OpenCodeAskQueue,
  openCodeServerRoot,
  streamOpenCodeWorkspace,
  trustedOpenCodeOrigin,
  type FetchLike,
} from "../src/opencode-agent.ts";

const ctx = { sessionId: "box_1", agentId: "agent_1", openCodeSessionId: "ses_workspace" };

describe("trustedOpenCodeOrigin", () => {
  test("allows loopback and private LAN hosts", () => {
    expect(trustedOpenCodeOrigin("http://127.0.0.1:4096/v1")).toBe("http://127.0.0.1:4096");
    expect(trustedOpenCodeOrigin("http://192.168.1.50:4096")).toBe("http://192.168.1.50:4096");
  });

  test("rejects link-local and public hosts", () => {
    expect(() => trustedOpenCodeOrigin("http://169.254.169.254/latest/meta-data/")).toThrow();
    expect(() => trustedOpenCodeOrigin("https://example.com/v1")).toThrow();
  });
});

describe("openCodeServerRoot", () => {
  test("strips a chat-gateway /v1 suffix", () => {
    expect(openCodeServerRoot("http://127.0.0.1:4096/v1")).toBe("http://127.0.0.1:4096");
    expect(openCodeServerRoot("http://127.0.0.1:4096/v1/")).toBe("http://127.0.0.1:4096");
    expect(openCodeServerRoot("http://127.0.0.1:4096")).toBe("http://127.0.0.1:4096");
  });
});

describe("interpretOpenCodeEvent", () => {
  test("maps text, tools, permissions, and completion for this session only", () => {
    expect(
      interpretOpenCodeEvent(
        { type: "session.text.delta", properties: { sessionID: "ses_workspace", delta: "Hi" } },
        ctx,
      ).events,
    ).toEqual([{ type: "delta", sessionId: "box_1", agentId: "agent_1", text: "Hi" }]);

    expect(
      interpretOpenCodeEvent(
        { type: "session.text.delta", properties: { sessionID: "ses_other", delta: "nope" } },
        ctx,
      ).events,
    ).toEqual([]);

    const tool = interpretOpenCodeEvent(
      {
        type: "session.tool.called",
        properties: {
          sessionID: "ses_workspace",
          callID: "call_1",
          name: "read",
          input: { path: "a.txt" },
        },
      },
      ctx,
    );
    expect(tool.events[0]).toMatchObject({ type: "tool_call", name: "read", callId: "call_1" });

    const done = interpretOpenCodeEvent(
      { type: "session.execution.completed", properties: { sessionID: "ses_workspace" } },
      ctx,
    );
    expect(done.terminal).toBe(true);
    expect(done.events[0]).toMatchObject({ type: "done", finishReason: "stop" });
  });
});

describe("streamOpenCodeWorkspace", () => {
  test("creates a directory session, prompts, and allows a permission once", async () => {
    const calls: Array<{ url: string; method: string; body?: Uint8Array; authorization?: string }> =
      [];
    const sent: BotBoxEvent[] = [];
    const sessions = new Map<string, string>();

    const fetchImpl: FetchLike = async (input, init) => {
      const url = input instanceof URL ? input.href : String(input);
      const body = init?.body instanceof Uint8Array ? init.body : undefined;
      calls.push({
        url,
        method: init?.method ?? "GET",
        body,
        authorization: new Headers(init?.headers).get("authorization") ?? undefined,
      });
      if (url.endsWith("/api/session") && init?.method === "POST") {
        return Response.json({ data: { id: "ses_workspace" } });
      }
      if (url.endsWith("/prompt")) return new Response(null, { status: 200 });
      if (url.endsWith("/reply")) return new Response(null, { status: 204 });
      if (url.includes("/api/event")) {
        const sse = [
          { type: "session.text.delta", properties: { sessionID: "ses_workspace", delta: "Hi" } },
          {
            type: "permission.asked",
            properties: { sessionID: "ses_workspace", id: "perm_1", permission: "bash" },
          },
          { type: "session.execution.completed", properties: { sessionID: "ses_workspace" } },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join("");
        return new Response(sse);
      }
      return new Response("missing", { status: 500 });
    };

    await streamOpenCodeWorkspace({
      baseUrl: "http://127.0.0.1:4096/v1",
      password: "s3cret",
      directory: "/tmp/ws/agent_1",
      messages: [
        { role: "user", content: "older" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "review the workspace" },
      ],
      sessionId: "box_1",
      agentId: "agent_1",
      sessions,
      approvalMode: "allow",
      fetchImpl,
      onEvent: (event) => {
        sent.push(event);
      },
    });

    expect(calls[0]?.url).toBe("http://127.0.0.1:4096/api/session");
    expect(calls[0]?.authorization).toBe(`Basic ${btoa("opencode:s3cret")}`);
    const created = JSON.parse(new TextDecoder().decode(await gunzip(calls[0]!.body!))) as {
      location: { directory: string };
    };
    expect(created.location.directory).toBe("/tmp/ws/agent_1");

    const prompt = calls.find((call) => call.url.endsWith("/prompt"));
    const promptBody = JSON.parse(new TextDecoder().decode(await gunzip(prompt!.body!))) as {
      text: string;
    };
    expect(promptBody.text).toBe("review the workspace");
    expect(latestUserText([{ role: "user", content: "only" }])).toBe("only");

    const reply = calls.find((call) => call.url.endsWith("/reply"));
    expect(reply?.url).toContain("/permission/perm_1/reply");
    const replyBody = JSON.parse(new TextDecoder().decode(await gunzip(reply!.body!))) as {
      decision: string;
    };
    expect(replyBody.decision).toBe("once");

    expect(sent.map((event) => event.type)).toEqual(["delta", "queue_status", "done"]);
    expect(sessions.get("/tmp/ws/agent_1")).toBe("ses_workspace");

    calls.length = 0;
    await streamOpenCodeWorkspace({
      baseUrl: "http://127.0.0.1:4096/v1",
      directory: "/tmp/ws/agent_1",
      messages: [{ role: "user", content: "next" }],
      sessionId: "box_1",
      agentId: "agent_1",
      sessions,
      approvalMode: "ask",
      fetchImpl,
      onEvent: () => {},
    });
    expect(calls.some((call) => call.url.endsWith("/api/session"))).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/reply"))).toBe(false);
  });

  test("rejects an empty user turn without calling OpenCode", async () => {
    let called = false;
    const sent: BotBoxEvent[] = [];
    await streamOpenCodeWorkspace({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/tmp/ws/agent_1",
      messages: [{ role: "assistant", content: "hi" }],
      sessionId: "box_1",
      agentId: "agent_1",
      sessions: new Map(),
      approvalMode: "ask",
      fetchImpl: async () => {
        called = true;
        return new Response(null, { status: 500 });
      },
      onEvent: (event) => {
        sent.push(event);
      },
    });
    expect(called).toBe(false);
    expect(sent[0]).toMatchObject({ type: "error", code: "empty_prompt" });
  });

  test("ask mode queues a permission until resolve replies once or reject", async () => {
    const calls: Array<{ url: string; body?: Uint8Array }> = [];
    const askQueue = new OpenCodeAskQueue();
    const sent: BotBoxEvent[] = [];
    const fetchImpl: FetchLike = async (input, init) => {
      const url = input instanceof URL ? input.href : String(input);
      calls.push({
        url,
        body: init?.body instanceof Uint8Array ? init.body : undefined,
      });
      if (url.endsWith("/api/session") && init?.method === "POST") {
        return Response.json({ data: { id: "ses_workspace" } });
      }
      if (url.endsWith("/prompt")) return new Response(null, { status: 200 });
      if (url.endsWith("/reply")) return new Response(null, { status: 204 });
      if (url.includes("/api/event")) {
        const sse = [
          {
            type: "permission.asked",
            properties: { sessionID: "ses_workspace", id: "perm_ask", permission: "edit" },
          },
          { type: "session.execution.completed", properties: { sessionID: "ses_workspace" } },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join("");
        return new Response(sse);
      }
      return new Response("missing", { status: 500 });
    };

    await streamOpenCodeWorkspace({
      baseUrl: "http://127.0.0.1:4096",
      directory: "/tmp/ws/agent_1",
      messages: [{ role: "user", content: "edit a file" }],
      sessionId: "box_1",
      agentId: "agent_1",
      sessions: new Map(),
      approvalMode: "ask",
      askQueue,
      fetchImpl,
      onEvent: (event) => {
        sent.push(event);
      },
    });

    expect(calls.some((call) => call.url.endsWith("/reply"))).toBe(false);
    expect(askQueue.get("perm_ask")?.detail).toBe("edit");
    expect(sent[0]).toMatchObject({ type: "queue_status", taskId: "perm_ask", status: "pending" });

    const approved = await askQueue.resolve("perm_ask", "once", fetchImpl);
    expect(approved).toMatchObject({
      type: "queue_status",
      status: "approved",
      taskId: "perm_ask",
    });
    const once = calls.find((call) => call.url.includes("/permission/perm_ask/reply"));
    expect(once).toBeTruthy();
    const onceBody = JSON.parse(new TextDecoder().decode(await gunzip(once!.body!))) as {
      decision: string;
    };
    expect(onceBody.decision).toBe("once");
    expect(askQueue.get("perm_ask")).toBeUndefined();

    askQueue.register({
      taskId: "perm_deny",
      agentId: "agent_1",
      detail: "bash",
      origin: "http://127.0.0.1:4096",
      openCodeSessionId: "ses_workspace",
    });
    const rejected = await askQueue.resolve("perm_deny", "reject", fetchImpl);
    expect(rejected).toMatchObject({
      type: "queue_status",
      status: "rejected",
      taskId: "perm_deny",
    });
    const deny = calls.find((call) => call.url.includes("/permission/perm_deny/reply"));
    const denyBody = JSON.parse(new TextDecoder().decode(await gunzip(deny!.body!))) as {
      decision: string;
    };
    expect(denyBody.decision).toBe("reject");
  });
});

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const part = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const stream = new Blob([part]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
