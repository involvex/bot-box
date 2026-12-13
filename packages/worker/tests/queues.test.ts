import { describe, expect, test } from "bun:test";
import worker, { type Env } from "../src/index.ts";

describe("POST /v1/queues/:id/approve|reject", () => {
  test("forwards approve to the runner", async () => {
    const forwarded: string[] = [];
    const env = fakeEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_1/approve", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, taskId: "perm_1", status: "approved" });
    expect(JSON.parse(forwarded[0]!)).toEqual({ kind: "queue_approve", taskId: "perm_1" });
  });

  test("forwards reject to the runner", async () => {
    const forwarded: string[] = [];
    const env = fakeEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_2/reject", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, taskId: "perm_2", status: "rejected" });
    expect(JSON.parse(forwarded[0]!)).toEqual({ kind: "queue_reject", taskId: "perm_2" });
  });

  test("returns 503 when the runner is down", async () => {
    const env = fakeEnv([], 503);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/queues/perm_1/approve", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "runner_unavailable" });
  });
});

function fakeEnv(forwarded: string[], forwardStatus: number): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no d1");
      },
    },
    SESSION_HUB: {
      idFromName() {
        return "global";
      },
      get() {
        return {
          fetch: async (input: Request | string, init?: RequestInit) => {
            const url = typeof input === "string" ? input : input.url;
            if (url.includes("/runner/forward")) {
              const body = init?.body ?? (typeof input === "string" ? "" : await input.text());
              forwarded.push(String(body));
              return new Response(JSON.stringify({ ok: true }), { status: forwardStatus });
            }
            return new Response(JSON.stringify({ ok: true }));
          },
        };
      },
    },
  } as unknown as Env;
}
