import type { BotBoxEvent, ChatMessage, DoneEvent } from "@botbox/protocol";

type JsonRpcId = number | string;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
};

type PermissionOption = {
  optionId?: string;
  name?: string;
  kind?: string;
};

type PendingPermission = {
  rpcId: JsonRpcId;
  agentId: string;
  optionId: string;
  reply: (result: unknown) => void;
};

export type AcpApproval = "ask" | "allow";

/**
 * In-memory ACP permission replies. Distinct from OpenCodeAskQueue (HTTP).
 * Approve/Reject on the shell resolve these by taskId.
 */
export class AcpAskQueue {
  private pending = new Map<string, PendingPermission>();

  register(taskId: string, entry: PendingPermission): void {
    this.pending.set(taskId, entry);
  }

  resolve(taskId: string, decision: "once" | "reject"): BotBoxEvent | null {
    const entry = this.pending.get(taskId);
    if (!entry) return null;
    this.pending.delete(taskId);
    if (decision === "once") {
      entry.reply({
        outcome: { outcome: "selected", optionId: entry.optionId },
      });
    } else {
      entry.reply({ outcome: { outcome: "cancelled" } });
    }
    return {
      type: "queue_status",
      taskId,
      agentId: entry.agentId,
      status: decision === "once" ? "approved" : "rejected",
    };
  }
}

function latestUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && typeof msg.content === "string" && msg.content.trim()) {
      return msg.content;
    }
  }
  return "";
}

function textFromContent(content: unknown): string | null {
  if (!content || typeof content !== "object") return null;
  const block = content as { type?: string; text?: string };
  if (block.type === "text" && typeof block.text === "string") return block.text;
  return null;
}

function pickAllowOnceOption(options: PermissionOption[] | undefined): string | undefined {
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const byKind = options.find((o) => o.kind === "allow_once");
  if (byKind?.optionId) return byKind.optionId;
  return options[0]?.optionId;
}

function finishReasonFromStop(stopReason: unknown): DoneEvent["finishReason"] {
  switch (stopReason) {
    case "max_tokens":
      return "length";
    case "cancelled":
      return "cancelled";
    case "refusal":
      return "error";
    default:
      return "stop";
  }
}

/**
 * Spawn an ACP agent over stdio (NDJSON JSON-RPC). Subset:
 * initialize → session/new → session/prompt; map session/update and
 * session/request_permission onto BotBox events.
 */
export async function streamAcpProcess(opts: {
  command?: string;
  cwd: string;
  messages: ChatMessage[];
  sessionId: string;
  agentId: string;
  approvalMode: AcpApproval;
  askQueue: AcpAskQueue;
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
  spawn?: typeof Bun.spawn;
}): Promise<void> {
  const command = opts.command?.trim() || process.env.BOTBOX_ACP_PROVIDER?.trim() || "";
  if (!command) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "acp_provider_unset",
      message: "set BOTBOX_ACP_PROVIDER to an ACP agent executable (stdio JSON-RPC)",
    });
    return;
  }

  const promptText = latestUserText(opts.messages);
  if (!promptText) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "acp_empty_prompt",
      message: "no user message to send to the ACP agent",
    });
    return;
  }

  const spawn = opts.spawn ?? Bun.spawn;
  let nextId = 1;
  const pending = new Map<
    JsonRpcId,
    { resolve: (msg: JsonRpcMessage) => void; reject: (err: Error) => void }
  >();
  let closed = false;

  let writeLine: (obj: unknown) => void = () => {};
  let kill: (() => void) | undefined;

  try {
    const proc = spawn([command], {
      cwd: opts.cwd,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    kill = () => {
      try {
        proc.kill();
      } catch {
        /* already exited */
      }
    };
    const exitPromise = proc.exited.then((code) => code ?? 1);
    writeLine = (obj: unknown) => {
      proc.stdin.write(`${JSON.stringify(obj)}\n`);
    };

    const pumpStdout = (async () => {
      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          let msg: JsonRpcMessage;
          try {
            msg = JSON.parse(line) as JsonRpcMessage;
          } catch {
            continue;
          }
          await handleIncoming(msg);
        }
      }
    })();

    void (async () => {
      try {
        const errText = await new Response(proc.stderr).text();
        if (errText.trim()) {
          console.error(`[botbox-runner] acp stderr: ${errText.trim().slice(0, 500)}`);
        }
      } catch {
        /* ignore */
      }
    })();

    async function handleIncoming(msg: JsonRpcMessage): Promise<void> {
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
        const waiter = pending.get(msg.id);
        if (waiter) {
          pending.delete(msg.id);
          waiter.resolve(msg);
        }
        return;
      }
      if (msg.method === "session/update") {
        await onSessionUpdate(msg.params);
        return;
      }
      if (msg.method === "session/request_permission" && msg.id !== undefined) {
        await onRequestPermission(msg.id, msg.params);
      }
    }

    async function onSessionUpdate(params: unknown): Promise<void> {
      if (!params || typeof params !== "object") return;
      const p = params as { update?: Record<string, unknown> };
      const update =
        p.update && typeof p.update === "object"
          ? p.update
          : (params as Record<string, unknown>);
      const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
      if (kind === "agent_message_chunk") {
        const text = textFromContent(update.content);
        if (text) {
          await opts.onEvent({
            type: "delta",
            sessionId: opts.sessionId,
            agentId: opts.agentId,
            text,
          });
        }
        return;
      }
      if (kind === "tool_call") {
        const callId =
          typeof update.toolCallId === "string"
            ? update.toolCallId
            : `acp_${crypto.randomUUID().slice(0, 8)}`;
        const name =
          (typeof update.title === "string" && update.title) ||
          (typeof update.kind === "string" && update.kind) ||
          "tool";
        await opts.onEvent({
          type: "tool_call",
          sessionId: opts.sessionId,
          agentId: opts.agentId,
          callId,
          name,
          argumentsJson: JSON.stringify({
            kind: update.kind ?? null,
            status: update.status ?? null,
          }),
        });
      }
    }

    async function onRequestPermission(rpcId: JsonRpcId, params: unknown): Promise<void> {
      const p = (params && typeof params === "object" ? params : {}) as {
        options?: PermissionOption[];
        title?: string;
        description?: string;
        toolCall?: { toolCallId?: string };
      };
      const allowId = pickAllowOnceOption(p.options) ?? "allow_once";
      if (opts.approvalMode === "allow") {
        writeLine({
          jsonrpc: "2.0",
          id: rpcId,
          result: { outcome: { outcome: "selected", optionId: allowId } },
        });
        return;
      }

      const taskId =
        (typeof p.toolCall?.toolCallId === "string" && p.toolCall.toolCallId) ||
        `acp_perm_${crypto.randomUUID().slice(0, 8)}`;
      const detail = [p.title, p.description].filter(Boolean).join(" — ") || "ACP permission";

      await new Promise<void>((resolve) => {
        opts.askQueue.register(taskId, {
          rpcId,
          agentId: opts.agentId,
          optionId: allowId,
          reply: (result) => {
            writeLine({ jsonrpc: "2.0", id: rpcId, result });
            resolve();
          },
        });
        void opts.onEvent({
          type: "queue_status",
          taskId,
          agentId: opts.agentId,
          status: "pending",
          detail,
        });
      });
    }

    function request(method: string, params: unknown): Promise<JsonRpcMessage> {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (closed) {
          reject(new Error("acp process closed"));
          return;
        }
        pending.set(id, { resolve, reject });
        writeLine({ jsonrpc: "2.0", id, method, params });
      });
    }

    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "botbox-runner", version: "0.0.0" },
    });
    if (init.error) {
      throw new Error(init.error.message ?? "acp initialize failed");
    }

    const created = await request("session/new", {
      cwd: opts.cwd,
      mcpServers: [],
    });
    if (created.error) {
      throw new Error(created.error.message ?? "acp session/new failed");
    }
    const acpSessionId =
      created.result &&
      typeof created.result === "object" &&
      typeof (created.result as { sessionId?: unknown }).sessionId === "string"
        ? (created.result as { sessionId: string }).sessionId
        : "";
    if (!acpSessionId) {
      throw new Error("acp session/new response had no sessionId");
    }

    const prompted = await request("session/prompt", {
      sessionId: acpSessionId,
      prompt: [{ type: "text", text: promptText }],
    });
    if (prompted.error) {
      throw new Error(prompted.error.message ?? "acp session/prompt failed");
    }

    const stopReason =
      prompted.result &&
      typeof prompted.result === "object" &&
      "stopReason" in (prompted.result as object)
        ? (prompted.result as { stopReason?: unknown }).stopReason
        : "end_turn";

    await opts.onEvent({
      type: "done",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      finishReason: finishReasonFromStop(stopReason),
    });

    closed = true;
    kill?.();
    await Promise.race([pumpStdout, exitPromise]);
  } catch (err) {
    closed = true;
    kill?.();
    for (const waiter of pending.values()) {
      waiter.reject(err instanceof Error ? err : new Error(String(err)));
    }
    pending.clear();
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "acp_provider_failed",
      message: err instanceof Error ? err.message : "acp provider failed",
    });
  }
}
