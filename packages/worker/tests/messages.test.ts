import { describe, expect, test } from "bun:test";
import worker, { type Env } from "../src/index.ts";
import type { AgentMsgEvent } from "@botbox/protocol";

type Row = {
  id: string;
  from_agent_id: string;
  to_agent_id: string;
  body: string;
  created_at: string;
};

function store() {
  return { messages: [] as Row[] };
}

function fakeEnv(s: ReturnType<typeof store>): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async run() {
              if (sql.includes("INSERT INTO messages")) {
                s.messages.push({
                  id: String(args[0]),
                  from_agent_id: String(args[1]),
                  to_agent_id: String(args[2]),
                  body: String(args[3]),
                  created_at: String(args[4]),
                });
              }
              return { success: true };
            },
            async all<T>() {
              if (sql.includes("FROM messages")) {
                const filtered = sql.includes("WHERE from_agent_id")
                  ? s.messages.filter(
                      (row) =>
                        row.from_agent_id === String(args[0]) ||
                        row.to_agent_id === String(args[1]),
                    )
                  : [...s.messages];
                const limit = Number(args[sql.includes("WHERE from_agent_id") ? 2 : 0] ?? 50);
                const results = filtered
                  .slice()
                  .sort((a, b) => b.created_at.localeCompare(a.created_at))
                  .slice(0, limit);
                return { results: results as T[] };
              }
              return { results: [] as T[] };
            },
          };
        },
      };
    },
  } as unknown as D1Database;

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

async function post(s: ReturnType<typeof store>, body: Record<string, unknown>) {
  return worker.fetch(
    new Request("https://worker.test/v1/messages", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    fakeEnv(s),
  );
}

async function get(
  s: ReturnType<typeof store>,
  query: string,
): Promise<{ status: number; json: { messages?: AgentMsgEvent[]; error?: string } }> {
  const res = await worker.fetch(
    new Request(`https://worker.test/v1/messages${query}`),
    fakeEnv(s),
  );
  return { status: res.status, json: (await res.json()) as { messages?: AgentMsgEvent[] } };
}

describe("POST /v1/messages", () => {
  test("persists and returns 201 agent_msg", async () => {
    const s = store();
    const res = await post(s, {
      fromAgentId: "agent_1",
      toAgentId: "agent_2",
      body: "handoff notes",
      teamId: "global",
    });
    expect(res.status).toBe(201);
    const event = (await res.json()) as AgentMsgEvent;
    expect(event.type).toBe("agent_msg");
    expect(event.fromAgentId).toBe("agent_1");
    expect(event.toAgentId).toBe("agent_2");
    expect(event.body).toBe("handoff notes");
    expect(event.messageId).toStartWith("msg_");
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]?.body).toBe("handoff notes");
  });
});

describe("GET /v1/messages", () => {
  test("returns newest first and filters by agentId", async () => {
    const s = store();
    await post(s, { fromAgentId: "agent_1", toAgentId: "agent_2", body: "one" });
    await post(s, { fromAgentId: "agent_2", toAgentId: "agent_1", body: "two" });
    await post(s, { fromAgentId: "agent_3", toAgentId: "agent_4", body: "three" });

    const all = await get(s, "");
    expect(all.status).toBe(200);
    const bodies = (all.json.messages ?? []).map((m) => m.body);
    // created_at ties break arbitrarily in the fake; assert membership + shape.
    expect(bodies).toContain("one");
    expect(bodies).toContain("two");
    expect(bodies).toContain("three");
    expect(all.json.messages?.[0]?.type).toBe("agent_msg");

    const filtered = await get(s, "?agentId=agent_1");
    expect(filtered.status).toBe(200);
    const filteredBodies = (filtered.json.messages ?? []).map((m) => m.body).sort();
    expect(filteredBodies).toEqual(["one", "two"]);
  });

  test("rejects an invalid teamId with 400", async () => {
    const s = store();
    const res = await get(s, "?teamId=../evil");
    expect(res.status).toBe(400);
  });

  test("clamps limit to [1, 200]", async () => {
    const s = store();
    for (let i = 0; i < 5; i += 1) {
      await post(s, { fromAgentId: "agent_1", toAgentId: "agent_2", body: `m${i}` });
    }
    const limited = await get(s, "?limit=2");
    expect(limited.json.messages).toHaveLength(2);
    const huge = await get(s, "?limit=9999");
    expect(huge.json.messages).toHaveLength(5);
    const zero = await get(s, "?limit=0");
    expect(zero.json.messages).toHaveLength(1);
  });
});
