import { describe, expect, test } from "bun:test";
import {
  eventSessionId,
  eventsAfter,
  formatSse,
  sessionSettled,
  trimEventLog,
  type LoggedEvent,
} from "../src/event-log.ts";

const delta = (sessionId: string, text: string) =>
  ({ type: "delta", sessionId, agentId: "agent_1", text }) as const;

describe("event log resume helpers", () => {
  test("eventsAfter returns later events for one session", () => {
    const log: LoggedEvent[] = [
      { id: 1, sessionId: "ses_a", event: delta("ses_a", "one") },
      { id: 2, sessionId: "ses_b", event: delta("ses_b", "other") },
      { id: 3, sessionId: "ses_a", event: delta("ses_a", "two") },
      {
        id: 4,
        sessionId: null,
        event: {
          type: "agent_msg",
          fromAgentId: "agent_1",
          toAgentId: "agent_2",
          messageId: "msg_1",
          body: "hi",
          createdAt: "2026-12-31T00:00:00.000Z",
        },
      },
    ];
    expect(eventsAfter(log, 1, "ses_a").map((row) => row.id)).toEqual([3]);
    expect(eventSessionId(delta("ses_a", "x"))).toBe("ses_a");
  });

  test("sessionSettled is true after done", () => {
    const log: LoggedEvent[] = [
      { id: 1, sessionId: "ses_a", event: delta("ses_a", "hi") },
      {
        id: 2,
        sessionId: "ses_a",
        event: { type: "done", sessionId: "ses_a", agentId: "agent_1", finishReason: "stop" },
      },
    ];
    expect(sessionSettled(log, "ses_a")).toBe(true);
    expect(sessionSettled(log, "ses_missing")).toBe(false);
  });

  test("formatSse writes an id line and trims the ring", () => {
    expect(formatSse(7, delta("ses_a", "Hi"))).toBe(
      'id: 7\ndata: {"type":"delta","sessionId":"ses_a","agentId":"agent_1","text":"Hi"}\n\n',
    );
    const log: LoggedEvent[] = [
      { id: 1, sessionId: "ses_a", event: delta("ses_a", "a") },
      { id: 2, sessionId: "ses_a", event: delta("ses_a", "b") },
      { id: 3, sessionId: "ses_a", event: delta("ses_a", "c") },
    ];
    trimEventLog(log, 2);
    expect(log.map((row) => row.id)).toEqual([2, 3]);
  });
});
