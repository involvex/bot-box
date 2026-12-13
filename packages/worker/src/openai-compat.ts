import type { BotBoxEvent, ChatMessage } from "@botbox/protocol";

export type StreamCallbacks = {
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
};

/** Map OpenAI SSE chat.completion.chunk lines into Bot-Box events. */
export function parseOpenAiSseChunk(
  data: string,
  ctx: { sessionId: string; agentId: string },
): BotBoxEvent[] {
  if (data === "[DONE]") {
    return [
      {
        type: "done",
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        finishReason: "stop",
      },
    ];
  }
  try {
    const json = JSON.parse(data) as {
      choices?: Array<{
        delta?: {
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string | null;
      }>;
      error?: { message?: string; code?: string };
    };
    if (json.error) {
      return [
        {
          type: "error",
          sessionId: ctx.sessionId,
          agentId: ctx.agentId,
          code: json.error.code ?? "provider_error",
          message: json.error.message ?? "provider error",
        },
      ];
    }
    const events: BotBoxEvent[] = [];
    const choice = json.choices?.[0];
    if (!choice) return events;
    const text = choice.delta?.content;
    if (text) {
      events.push({
        type: "delta",
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        text,
      });
    }
    for (const tc of choice.delta?.tool_calls ?? []) {
      events.push({
        type: "tool_call",
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        callId: tc.id ?? "call_unknown",
        name: tc.function?.name ?? "unknown",
        argumentsJson: tc.function?.arguments ?? "{}",
      });
    }
    if (choice.finish_reason) {
      const finishReason =
        choice.finish_reason === "tool_calls"
          ? "tool_calls"
          : choice.finish_reason === "length"
            ? "length"
            : "stop";
      events.push({
        type: "done",
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        finishReason,
      });
    }
    return events;
  } catch {
    return [
      {
        type: "error",
        sessionId: ctx.sessionId,
        agentId: ctx.agentId,
        code: "parse_error",
        message: "failed to parse provider SSE chunk",
      },
    ];
  }
}

export async function streamOpenAiCompatible(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  sessionId: string;
  agentId: string;
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${opts.apiKey}`,
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({
      model: opts.model,
      stream: true,
      messages: opts.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.name ? { name: m.name } : {}),
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
      })),
    }),
  });

  if (!res.ok || !res.body) {
    const message = await res.text().catch(() => res.statusText);
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: `http_${res.status}`,
      message: message || "provider request failed",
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
    const parts = buffer.split("\n");
    buffer = parts.pop() ?? "";
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      const events = parseOpenAiSseChunk(data, {
        sessionId: opts.sessionId,
        agentId: opts.agentId,
      });
      for (const event of events) {
        await opts.onEvent(event);
      }
    }
  }
}
