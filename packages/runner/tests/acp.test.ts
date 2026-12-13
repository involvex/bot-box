import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { BotBoxEvent } from "@botbox/protocol";
import { AcpAskQueue, streamAcpProcess } from "../src/acp.ts";

const fakeAgent = join(import.meta.dir, "fixtures", "fake-acp-agent.ts");

describe("streamAcpProcess", () => {
  test("errors when BOTBOX_ACP_PROVIDER is unset", async () => {
    const events: BotBoxEvent[] = [];
    const prev = process.env.BOTBOX_ACP_PROVIDER;
    delete process.env.BOTBOX_ACP_PROVIDER;
    try {
      await streamAcpProcess({
        cwd: process.cwd(),
        messages: [{ role: "user", content: "hi" }],
        sessionId: "ses_1",
        agentId: "agent_1",
        approvalMode: "allow",
        askQueue: new AcpAskQueue(),
        onEvent: (event) => {
          events.push(event);
        },
      });
    } finally {
      if (prev === undefined) delete process.env.BOTBOX_ACP_PROVIDER;
      else process.env.BOTBOX_ACP_PROVIDER = prev;
    }
    expect(events[0]).toMatchObject({ type: "error", code: "acp_provider_unset" });
  });

  test("emits delta, tool_call, and done from a fake ACP agent", async () => {
    const events: BotBoxEvent[] = [];
    await streamAcpProcess({
      command: process.execPath,
      cwd: process.cwd(),
      messages: [{ role: "user", content: "hi" }],
      sessionId: "ses_1",
      agentId: "agent_1",
      approvalMode: "allow",
      askQueue: new AcpAskQueue(),
      onEvent: (event) => {
        events.push(event);
      },
      spawn: ((argv: string[]) => {
        // argv[0] is command (bun); rewrite to run the fixture script.
        return Bun.spawn([process.execPath, fakeAgent], {
          cwd: process.cwd(),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, FAKE_ACP_ASK: "0" },
        });
      }) as unknown as typeof Bun.spawn,
    });
    expect(events.map((e) => e.type)).toEqual(["delta", "tool_call", "done"]);
    expect(events[0]).toMatchObject({ type: "delta", text: "hello from acp" });
    expect(events[1]).toMatchObject({ type: "tool_call", callId: "call_1", name: "read" });
    expect(events[2]).toMatchObject({ type: "done", finishReason: "stop" });
  });

  test("queues permission in ask mode and finishes after approve", async () => {
    const events: BotBoxEvent[] = [];
    const askQueue = new AcpAskQueue();
    const run = streamAcpProcess({
      command: process.execPath,
      cwd: process.cwd(),
      messages: [{ role: "user", content: "hi" }],
      sessionId: "ses_1",
      agentId: "agent_1",
      approvalMode: "ask",
      askQueue,
      onEvent: (event) => {
        events.push(event);
        if (event.type === "queue_status" && event.status === "pending") {
          const resolved = askQueue.resolve(event.taskId, "once");
          expect(resolved).toMatchObject({ type: "queue_status", status: "approved" });
        }
      },
      spawn: (() =>
        Bun.spawn([process.execPath, fakeAgent], {
          cwd: process.cwd(),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          env: { ...process.env, FAKE_ACP_ASK: "1" },
        })) as unknown as typeof Bun.spawn,
    });
    await run;
    expect(events.map((e) => e.type)).toContain("queue_status");
    expect(events.map((e) => e.type)).toContain("delta");
    expect(events.map((e) => e.type).at(-1)).toBe("done");
  });
});
