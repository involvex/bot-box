import type { BotBoxEvent, ChatMessage, QueueStatus } from "@botbox/protocol";

export type QueueTask = {
  taskId: string;
  agentId: string;
  detail: string;
  status: QueueStatus;
};

export type ApprovalMode = "ask" | "allow";

export class TaskQueue {
  private tasks = new Map<string, QueueTask>();

  constructor(private readonly approvalMode: ApprovalMode = "ask") {}

  enqueue(taskId: string, agentId: string, detail: string): BotBoxEvent {
    const status: QueueStatus = this.approvalMode === "allow" ? "approved" : "pending";
    this.tasks.set(taskId, { taskId, agentId, detail, status });
    return {
      type: "queue_status",
      taskId,
      agentId,
      status,
      detail: status === "pending" ? "awaiting approval" : detail,
    };
  }

  approve(taskId: string): BotBoxEvent | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.status = "approved";
    return {
      type: "queue_status",
      taskId,
      agentId: task.agentId,
      status: "approved",
      detail: task.detail,
    };
  }

  reject(taskId: string): BotBoxEvent | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.status = "rejected";
    return {
      type: "queue_status",
      taskId,
      agentId: task.agentId,
      status: "rejected",
      detail: task.detail,
    };
  }

  markRunning(taskId: string): BotBoxEvent | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    task.status = "running";
    return {
      type: "queue_status",
      taskId,
      agentId: task.agentId,
      status: "running",
      detail: task.detail,
    };
  }

  list(): QueueTask[] {
    return [...this.tasks.values()];
  }
}

/** Call a local OpenAI-compatible gateway (e.g. OpenCode serve). */
export async function streamLocalCompatible(opts: {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  sessionId: string;
  agentId: string;
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
}): Promise<void> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;

  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: opts.model,
      stream: true,
      messages: opts.messages,
    }),
  });

  if (!res.ok || !res.body) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: `http_${res.status}`,
      message: (await res.text().catch(() => res.statusText)) || "local provider failed",
    });
    return;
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
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") {
        await opts.onEvent({
          type: "done",
          sessionId: opts.sessionId,
          agentId: opts.agentId,
          finishReason: "stop",
        });
        continue;
      }
      try {
        const json = JSON.parse(data) as {
          choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
        };
        const text = json.choices?.[0]?.delta?.content;
        if (text) {
          await opts.onEvent({
            type: "delta",
            sessionId: opts.sessionId,
            agentId: opts.agentId,
            text,
          });
        }
      } catch {
        /* skip */
      }
    }
  }
}

export function workspaceForAgent(root: string, agentId: string): string {
  return `${root.replace(/[\\/]$/, "")}/${agentId}`;
}
