import type { BotBoxEvent } from "@botbox/protocol";

export const EVENT_LOG_CAP = 512;

export type LoggedEvent = {
  id: number;
  sessionId: string | null;
  event: BotBoxEvent;
};

/** Session-scoped chat events carry `sessionId`; fan-out events do not. */
export function eventSessionId(event: BotBoxEvent): string | null {
  if ("sessionId" in event && typeof event.sessionId === "string" && event.sessionId) {
    return event.sessionId;
  }
  return null;
}

export function eventsAfter(log: LoggedEvent[], after: number, sessionId: string): LoggedEvent[] {
  return log.filter((row) => row.id > after && row.sessionId === sessionId);
}

export function sessionSettled(log: LoggedEvent[], sessionId: string): boolean {
  for (let i = log.length - 1; i >= 0; i--) {
    const row = log[i]!;
    if (row.sessionId !== sessionId) continue;
    return row.event.type === "done" || row.event.type === "error";
  }
  return false;
}

export function trimEventLog(log: LoggedEvent[], cap = EVENT_LOG_CAP): void {
  if (log.length > cap) {
    log.splice(0, log.length - cap);
  }
}

export function formatSse(id: number, event: BotBoxEvent): string {
  return `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
}
