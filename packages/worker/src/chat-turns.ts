import type { ChatMessage } from "@botbox/protocol";

export const CHAT_TURN_LIMIT_DEFAULT = 40;
export const SESSION_LIST_LIMIT_DEFAULT = 50;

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

export type ChatSessionSummary = {
  sessionId: string;
  agentId: string;
  teamId: string;
  turnCount: number;
  preview: string;
  startedAt: string;
  lastActivityAt: string;
};

const ROLES = new Set<ChatTurnRole>(["system", "user", "assistant", "tool"]);

export function isChatTurnRole(value: unknown): value is ChatTurnRole {
  return typeof value === "string" && ROLES.has(value as ChatTurnRole);
}

export function clampSessionListLimit(limit: number | undefined): number {
  const raw = typeof limit === "number" && Number.isFinite(limit) ? Math.floor(limit) : NaN;
  if (!Number.isFinite(raw)) return SESSION_LIST_LIMIT_DEFAULT;
  return Math.max(1, Math.min(200, raw));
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

/** Last persisted turn for a session, or null when the session is empty. */
export async function loadLastChatTurn(
  db: D1Database,
  sessionId: string,
): Promise<ChatMessage | null> {
  const sid = sessionId.trim();
  if (!sid) return null;
  const row = await db
    .prepare(
      `SELECT role, content FROM chat_turns
       WHERE session_id = ?
       ORDER BY seq DESC
       LIMIT 1`,
    )
    .bind(sid)
    .first<{ role: string; content: string }>();
  if (!row || !isChatTurnRole(row.role)) return null;
  return { role: row.role, content: row.content ?? "" };
}

/**
 * Append unless the last turn is already the same role + content.
 * A dropped stream retry re-POSTs the same user text; a second `done` must not
 * write the assistant twice. A later identical prompt still appends after an
 * assistant turn.
 */
export async function appendChatTurnUnlessDuplicate(
  db: D1Database,
  input: AppendChatTurnInput,
): Promise<ChatTurnRow | null> {
  try {
    const last = await loadLastChatTurn(db, input.sessionId);
    if (last && last.role === input.role && last.content === input.content) {
      return null;
    }
  } catch {
    /* D1 optional in unit tests */
  }
  return appendChatTurn(db, input);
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

export type ListChatSessionsInput = {
  agentId?: string;
  teamId?: string;
  limit?: number;
};

type SessionGroupRow = {
  sessionId: string;
  agentId: string;
  teamId: string;
  turnCount: number;
  startedAt: string;
  lastActivityAt: string;
};

/** Sessions that already have at least one persisted turn, newest activity first. */
export async function listChatSessions(
  db: D1Database,
  input: ListChatSessionsInput = {},
): Promise<ChatSessionSummary[]> {
  const agentId = input.agentId?.trim() ?? "";
  const teamId = (input.teamId ?? "global").trim() || "global";
  const limit = clampSessionListLimit(input.limit);

  const stmt = agentId
    ? db
        .prepare(
          `SELECT session_id as sessionId, agent_id as agentId, team_id as teamId,
                  COUNT(*) as turnCount, MIN(created_at) as startedAt, MAX(created_at) as lastActivityAt
             FROM chat_turns
            WHERE agent_id = ? AND team_id = ?
            GROUP BY session_id
            ORDER BY lastActivityAt DESC
            LIMIT ?`,
        )
        .bind(agentId, teamId, limit)
    : db
        .prepare(
          `SELECT session_id as sessionId, agent_id as agentId, team_id as teamId,
                  COUNT(*) as turnCount, MIN(created_at) as startedAt, MAX(created_at) as lastActivityAt
             FROM chat_turns
            WHERE team_id = ?
            GROUP BY session_id
            ORDER BY lastActivityAt DESC
            LIMIT ?`,
        )
        .bind(teamId, limit);

  const { results } = await stmt.all<SessionGroupRow>();
  const items: ChatSessionSummary[] = [];
  for (const row of results ?? []) {
    const sessionId = String(row.sessionId ?? "").trim();
    if (!sessionId) continue;
    const previewRow = await db
      .prepare(
        `SELECT content FROM chat_turns
          WHERE session_id = ? AND role = 'user'
          ORDER BY seq ASC
          LIMIT 1`,
      )
      .bind(sessionId)
      .first<{ content: string }>();
    items.push({
      sessionId,
      agentId: String(row.agentId ?? ""),
      teamId: String(row.teamId ?? teamId),
      turnCount: Number(row.turnCount) || 0,
      preview: previewRow?.content ?? "",
      startedAt: String(row.startedAt ?? ""),
      lastActivityAt: String(row.lastActivityAt ?? ""),
    });
  }
  return items;
}

/** Delete every persisted turn for a session. Returns the deleted row count. */
export async function deleteChatSession(db: D1Database, sessionId: string): Promise<number> {
  const sid = sessionId.trim();
  if (!sid) return 0;
  const countRow = await db
    .prepare(`SELECT COUNT(*) as n FROM chat_turns WHERE session_id = ?`)
    .bind(sid)
    .first<{ n: number }>();
  const existing = Number(countRow?.n) || 0;
  if (existing === 0) return 0;
  await db.prepare(`DELETE FROM chat_turns WHERE session_id = ?`).bind(sid).run();
  return existing;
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
