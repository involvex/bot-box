import { describe, expect, test } from "bun:test";
import {
  appendChatTurn,
  appendChatTurnUnlessDuplicate,
  deleteChatSession,
  latestUserContent,
  listChatSessions,
  loadChatTurns,
} from "../src/chat-turns.ts";
import worker, { type Env } from "../src/index.ts";
import type { ChatMessage } from "@botbox/protocol";

describe("chat-turns helpers", () => {
  test("append and load preserve order and limit", async () => {
    const db = fakeD1();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "one",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "assistant",
      content: "ack",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "two",
    });
    const turns = await loadChatTurns(db, "ses_agent_1", 40);
    expect(turns).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "ack" },
      { role: "user", content: "two" },
    ]);
    const limited = await loadChatTurns(db, "ses_agent_1", 2);
    expect(limited).toEqual([
      { role: "assistant", content: "ack" },
      { role: "user", content: "two" },
    ]);
  });

  test("latestUserContent reads the trailing user message", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "first" },
      { role: "assistant", content: "ok" },
      { role: "user", content: "second" },
    ];
    expect(latestUserContent(messages)).toBe("second");
    expect(latestUserContent([])).toBeNull();
  });

  test("duplicate last turn is not appended again", async () => {
    const db = fakeD1();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "hello",
    });
    const skipped = await appendChatTurnUnlessDuplicate(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "hello",
    });
    expect(skipped).toBeNull();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "assistant",
      content: "hi",
    });
    const again = await appendChatTurnUnlessDuplicate(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "hello",
    });
    expect(again?.seq).toBe(3);
    const turns = await loadChatTurns(db, "ses_agent_1");
    expect(turns).toEqual([
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
      { role: "user", content: "hello" },
    ]);
  });
});

describe("GET /v1/sessions/:id/turns", () => {
  test("returns persisted turns for a session", async () => {
    const db = fakeD1();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      teamId: "global",
      role: "user",
      content: "hello",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "assistant",
      content: "hi",
    });
    const env = fakeEnv(db);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/sessions/ses_agent_1/turns?limit=40"),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      sessionId: "ses_agent_1",
      turns: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
      ],
    });
  });
});

describe("GET /v1/sessions", () => {
  test("lists sessions for an agent with preview and counts", async () => {
    const db = fakeD1();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      teamId: "global",
      role: "user",
      content: "hello from default",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "assistant",
      content: "hi",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_1_2",
      agentId: "agent_1",
      role: "user",
      content: "later chat",
    });
    await appendChatTurn(db, {
      sessionId: "ses_agent_2",
      agentId: "agent_2",
      role: "user",
      content: "other agent",
    });
    const listed = await listChatSessions(db, { agentId: "agent_1", teamId: "global" });
    expect(listed.map((item) => item.sessionId).sort()).toEqual(["ses_agent_1", "ses_agent_1_2"]);
    const first = listed.find((item) => item.sessionId === "ses_agent_1");
    expect(first).toMatchObject({
      agentId: "agent_1",
      teamId: "global",
      turnCount: 2,
      preview: "hello from default",
    });

    const env = fakeEnv(db);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/sessions?agentId=agent_1&teamId=global&limit=50"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ sessionId: string; preview: string }> };
    expect(body.items.map((item) => item.sessionId).sort()).toEqual([
      "ses_agent_1",
      "ses_agent_1_2",
    ]);
    expect(body.items.some((item) => item.preview === "later chat")).toBe(true);
  });
});

describe("DELETE /v1/sessions/:id", () => {
  test("removes persisted turns and 404s when missing", async () => {
    const db = fakeD1();
    await appendChatTurn(db, {
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      role: "user",
      content: "hello",
    });
    const env = fakeEnv(db);
    const missing = await worker.fetch(
      new Request("https://worker.test/v1/sessions/ses_missing", { method: "DELETE" }),
      env,
    );
    expect(missing.status).toBe(404);

    const deleted = await worker.fetch(
      new Request("https://worker.test/v1/sessions/ses_agent_1", { method: "DELETE" }),
      env,
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({
      ok: true,
      sessionId: "ses_agent_1",
      deleted: 1,
    });
    expect(await loadChatTurns(db, "ses_agent_1")).toEqual([]);
    expect(await deleteChatSession(db, "ses_agent_1")).toBe(0);
  });
});

describe("POST /v1/chat/stream persists the user turn", () => {
  test("appends only the latest user message before streaming", async () => {
    const db = fakeD1();
    const env = fakeEnv(db);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_openai",
          teamId: "global",
          messages: [
            { role: "user", content: "first" },
            { role: "assistant", content: "ack" },
            { role: "user", content: "second" },
          ],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("missing_secret");
    const turns = await loadChatTurns(db, "ses_agent_1");
    expect(turns).toEqual([{ role: "user", content: "second" }]);
  });

  test("retry with the same user text does not append a second turn", async () => {
    const db = fakeD1();
    const env = fakeEnv(db);
    const body = JSON.stringify({
      sessionId: "ses_agent_1",
      agentId: "agent_1",
      providerProfileId: "profile_openai",
      teamId: "global",
      messages: [{ role: "user", content: "hello" }],
    });
    const first = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", { method: "POST", body }),
      env,
    );
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("missing_secret");
    const second = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", { method: "POST", body }),
      env,
    );
    expect(second.status).toBe(200);
    const turns = await loadChatTurns(db, "ses_agent_1");
    expect(turns).toEqual([{ role: "user", content: "hello" }]);
  });
});

type Row = {
  id: string;
  session_id: string;
  agent_id: string;
  team_id: string;
  role: string;
  content: string;
  seq: number;
  created_at: string;
};

function fakeD1(): D1Database {
  const rows: Row[] = [];
  return {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes("MAX(seq)")) {
                const sessionId = String(args[0] ?? "");
                const maxSeq = rows
                  .filter((row) => row.session_id === sessionId)
                  .reduce((max, row) => Math.max(max, row.seq), 0);
                return { maxSeq } as T;
              }
              if (sql.includes("COUNT(*)") && sql.includes("session_id")) {
                const sessionId = String(args[0] ?? "");
                return { n: rows.filter((row) => row.session_id === sessionId).length } as T;
              }
              if (sql.includes("role = 'user'") && sql.includes("LIMIT 1")) {
                const sessionId = String(args[0] ?? "");
                const firstUser = rows
                  .filter((row) => row.session_id === sessionId && row.role === "user")
                  .sort((a, b) => a.seq - b.seq)[0];
                return firstUser ? ({ content: firstUser.content } as T) : null;
              }
              if (sql.includes("FROM chat_turns") && sql.includes("LIMIT 1")) {
                const sessionId = String(args[0] ?? "");
                const last = rows
                  .filter((row) => row.session_id === sessionId)
                  .sort((a, b) => b.seq - a.seq)[0];
                return last ? ({ role: last.role, content: last.content } as T) : null;
              }
              return null;
            },
            async run() {
              if (sql.includes("INSERT INTO chat_turns")) {
                rows.push({
                  id: String(args[0]),
                  session_id: String(args[1]),
                  agent_id: String(args[2]),
                  team_id: String(args[3]),
                  role: String(args[4]),
                  content: String(args[5]),
                  seq: Number(args[6]),
                  created_at: String(args[7]),
                });
              }
              if (sql.includes("DELETE FROM chat_turns")) {
                const sessionId = String(args[0] ?? "");
                for (let i = rows.length - 1; i >= 0; i--) {
                  if (rows[i]!.session_id === sessionId) rows.splice(i, 1);
                }
              }
              return { success: true };
            },
            async all<T>() {
              if (sql.includes("GROUP BY session_id")) {
                const hasAgent = sql.includes("agent_id = ?");
                const agentId = hasAgent ? String(args[0] ?? "") : "";
                const teamId = String(args[hasAgent ? 1 : 0] ?? "global");
                const limit = Number(args[hasAgent ? 2 : 1] ?? 50);
                const grouped = new Map<string, Row[]>();
                for (const row of rows) {
                  if (row.team_id !== teamId) continue;
                  if (hasAgent && row.agent_id !== agentId) continue;
                  const bucket = grouped.get(row.session_id) ?? [];
                  bucket.push(row);
                  grouped.set(row.session_id, bucket);
                }
                const matched = [...grouped.entries()]
                  .map(([sessionId, bucket]) => {
                    const times = bucket.map((row) => row.created_at).sort();
                    return {
                      sessionId,
                      agentId: bucket[0]!.agent_id,
                      teamId: bucket[0]!.team_id,
                      turnCount: bucket.length,
                      startedAt: times[0] ?? "",
                      lastActivityAt: times[times.length - 1] ?? "",
                    };
                  })
                  .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
                  .slice(0, limit);
                return { results: matched as T[] };
              }
              if (sql.includes("FROM chat_turns") && sql.includes("ORDER BY seq DESC")) {
                const sessionId = String(args[0] ?? "");
                const limit = Number(args[1] ?? 40);
                const matched = rows
                  .filter((row) => row.session_id === sessionId)
                  .sort((a, b) => b.seq - a.seq)
                  .slice(0, limit)
                  .map((row) => ({ role: row.role, content: row.content }));
                return { results: matched as T[] };
              }
              return { results: [] as T[] };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

function fakeEnv(db: D1Database): Env {
  return {
    DB: db,
    SESSION_HUB: {
      idFromName() {
        return "global";
      },
      get() {
        return {
          fetch: async () => new Response(JSON.stringify({ ok: true })),
        };
      },
    },
  } as unknown as Env;
}
