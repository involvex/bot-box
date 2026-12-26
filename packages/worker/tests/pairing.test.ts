import { beforeEach, describe, expect, test } from "bun:test";
import worker, { resetMemoryPairing, type Env } from "../src/index.ts";

type PairRow = {
  code: string;
  device_id: string | null;
  token: string | null;
  expires_at: string;
  created_at: string;
};

function store() {
  return { rows: [] as PairRow[] };
}

describe("pairing codes", () => {
  beforeEach(() => {
    resetMemoryPairing();
  });

  test("complete mints a token once and replay fails", async () => {
    const s = store();
    const env = fakeEnv(s);
    const created = await worker.fetch(
      new Request("https://worker.test/v1/pair", { method: "POST" }),
      env,
    );
    expect(created.status).toBe(200);
    const challenge = (await created.json()) as { code: string; expiresAt: string };
    expect(challenge.code.length).toBeGreaterThan(0);

    const first = await worker.fetch(
      new Request("https://worker.test/v1/pair/complete", {
        method: "POST",
        body: JSON.stringify({ code: challenge.code }),
      }),
      env,
    );
    expect(first.status).toBe(200);
    const paired = (await first.json()) as { deviceId: string; token: string };
    expect(paired.deviceId.length).toBeGreaterThan(0);
    expect(paired.token.length).toBeGreaterThan(0);
    expect(s.rows[0]?.device_id).toBe(paired.deviceId);

    const replay = await worker.fetch(
      new Request("https://worker.test/v1/pair/complete", {
        method: "POST",
        body: JSON.stringify({ code: challenge.code }),
      }),
      env,
    );
    expect(replay.status).toBe(400);
    expect(await replay.json()).toEqual({ error: "code_used" });
  });

  test("unknown code returns 404", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/pair/complete", {
        method: "POST",
        body: JSON.stringify({ code: "MISSING1" }),
      }),
      fakeEnv(store()),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "code_not_found" });
  });

  test("expired code returns 400", async () => {
    const s = store();
    s.rows.push({
      code: "EXPIRED1",
      device_id: null,
      token: null,
      expires_at: "2020-01-01T00:00:00.000Z",
      created_at: "2020-01-01T00:00:00.000Z",
    });
    const res = await worker.fetch(
      new Request("https://worker.test/v1/pair/complete", {
        method: "POST",
        body: JSON.stringify({ code: "EXPIRED1" }),
      }),
      fakeEnv(s),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "code_expired" });
  });

  test("missing code returns 400", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/pair/complete", {
        method: "POST",
        body: JSON.stringify({}),
      }),
      fakeEnv(store()),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "code_required" });
  });
});

function fakeEnv(s: ReturnType<typeof store>): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (!sql.includes("FROM pairing")) return null;
              const row = s.rows.find((item) => item.code === String(args[0]));
              if (!row) return null;
              return {
                code: row.code,
                deviceId: row.device_id,
                token: row.token,
                expiresAt: row.expires_at,
                createdAt: row.created_at,
              } as T;
            },
            async run() {
              if (sql.includes("INSERT INTO pairing")) {
                s.rows.push({
                  code: String(args[0]),
                  device_id: null,
                  token: null,
                  expires_at: String(args[1]),
                  created_at: String(args[2]),
                });
              }
              if (sql.includes("UPDATE pairing SET")) {
                const code = String(args[2]);
                const now = String(args[3]);
                const row = s.rows.find((item) => item.code === code);
                if (row && row.expires_at > now && row.device_id == null && row.token == null) {
                  row.device_id = String(args[0]);
                  row.token = String(args[1]);
                }
              }
              return { success: true };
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
