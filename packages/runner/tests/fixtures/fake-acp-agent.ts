#!/usr/bin/env bun
/**
 * Minimal ACP agent for runner tests: initialize, session/new, session/prompt,
 * one agent_message_chunk, optional permission round-trip, then stopReason.
 *
 * Env:
 *   FAKE_ACP_ASK=1 — emit session/request_permission and wait for selected/cancelled
 */
export {};

const decoder = new TextDecoder();
let buffer = "";
let sessionId = "acp_ses_test";
let pendingPromptId: number | string | undefined;
const ask = process.env.FAKE_ACP_ASK === "1";

async function write(obj: unknown) {
  await Bun.write(Bun.stdout, `${JSON.stringify(obj)}\n`);
}

for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk, { stream: true });
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line) as {
      id?: number | string;
      method?: string;
      params?: { sessionId?: string };
      result?: unknown;
    };

    if (msg.method === "initialize" && msg.id !== undefined) {
      await write({
        jsonrpc: "2.0",
        id: msg.id,
        result: { protocolVersion: 1, agentCapabilities: {} },
      });
      continue;
    }
    if (msg.method === "session/new" && msg.id !== undefined) {
      await write({
        jsonrpc: "2.0",
        id: msg.id,
        result: { sessionId },
      });
      continue;
    }
    if (msg.method === "session/prompt" && msg.id !== undefined) {
      pendingPromptId = msg.id;
      const sid = msg.params?.sessionId ?? sessionId;
      await write({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "hello from acp" },
          },
        },
      });
      await write({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call_1",
            title: "read",
            kind: "read",
            status: "pending",
          },
        },
      });
      if (ask) {
        await write({
          jsonrpc: "2.0",
          id: 9001,
          method: "session/request_permission",
          params: {
            sessionId: sid,
            title: "Allow read?",
            toolCall: { toolCallId: "call_1" },
            options: [
              { optionId: "allow", name: "Allow once", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        continue;
      }
      await write({
        jsonrpc: "2.0",
        id: msg.id,
        result: { stopReason: "end_turn" },
      });
      process.exit(0);
    }
    // Permission reply from client (result for id 9001).
    if (msg.id === 9001 && msg.result !== undefined && pendingPromptId !== undefined) {
      await write({
        jsonrpc: "2.0",
        id: pendingPromptId,
        result: { stopReason: "end_turn" },
      });
      process.exit(0);
    }
  }
}
