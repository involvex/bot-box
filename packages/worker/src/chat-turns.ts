import type { ChatMessage } from "@botbox/protocol";

export const CHAT_TURN_LIMIT_DEFAULT = 40;

export type ChatTurnRole = ChatMessage["role"];

export type AppendChatTurnInput = {
  sessionId: string;
  agentId: string;
  teamId?: string;
  role: ChatTurnRole;
  content: string;
};

export type ChatTurnRow = {
  id: string;
  sessionId: string;
  agentId: string;
  teamId: string;
  role: ChatTurnRole;
  content: string;
  seq: number;
  createdAt: string;
};

const ROLES = new Set<ChatTurnRole>(["system", "user", "assistant", "tool"]);

export function isChatTurnRole(value: unknown): value is ChatTurnRole {
  return typeof value === "string" && ROLES.has(value as ChatTurnRole);
}

export async function appendChatTurn(
  db: D1Database,
  input: AppendChatTurnInput,
): Promise<ChatTurnRow> {
  const sessionId = input.sessionId.trim();
  const agentId = input.agentId.trim();
  const content = input.content;
  if (!sessionId || !agentId) {
    throw new Error("sessionId and agentId are required");
  }
  if (!isChatTurnRole(input.role)) {
    throw new Error("invalid chat turn role");
  }
  const teamId = (input.teamId ?? "global").trim() || "global";
  const createdAt = new Date().toISOString();
  const id = `turn_${crypto.randomUUID()}`;

  const maxRow = await db
    .prepare(`SELECT COALESCE(MAX(seq), 0) as maxSeq FROM chat_turns WHERE session_id = ?`)
    .bind(sessionId)
    .first<{ maxSeq: number }>();
  const seq = (maxRow?.maxSeq ?? 0) + 1;

  await db
    .prepare(
      `INSERT INTO chat_turns (id, session_id, agent_id, team_id, role, content, seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, sessionId, agentId, teamId, input.role, content, seq, createdAt)
    .run();

  return {
    id,
    sessionId,
    agentId,
    teamId,
    role: input.role,
    content,
    seq,
    createdAt,
  };
}

export async function loadChatTurns(
  db: D1Database,
  sessionId: string,
  limit = CHAT_TURN_LIMIT_DEFAULT,
): Promise<ChatMessage[]> {
  const sid = sessionId.trim();
  if (!sid) return [];
  const capped = Math.max(1, Math.min(200, Math.floor(limit) || CHAT_TURN_LIMIT_DEFAULT));

  const { results } = await db
    .prepare(
      `SELECT role, content FROM chat_turns
       WHERE session_id = ?
       ORDER BY seq DESC
       LIMIT ?`,
    )
    .bind(sid, capped)
    .all<{ role: string; content: string }>();

  const turns: ChatMessage[] = [];
  for (const row of results ?? []) {
    if (!isChatTurnRole(row.role)) continue;
    turns.push({ role: row.role, content: row.content ?? "" });
  }
  turns.reverse();
  return turns;
}

/** Last user message in a chat request body (the turn being sent). */
export function latestUserContent(messages: ChatMessage[] | undefined): string | null {
  if (!messages?.length) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    if (msg.role === "user" && typeof msg.content === "string" && msg.content.length > 0) {
      return msg.content;
    }
  }
  return null;
}
