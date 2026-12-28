import { describe, expect, test } from "bun:test";
import worker, { type Env } from "../src/index.ts";

function fakeEnv(): Env {
  return {
    DB: {
      prepare() {
        throw new Error("D1 unbound");
      },
    },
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
    BOTBOX_ENV: "dev",
  } as unknown as Env;
}

describe("CORS for the pairing UI", () => {
  test("answers preflight from the pairing origin", async () => {
    const res = await worker.fetch(
      new Request("http://127.0.0.1:8787/v1/teams", {
        method: "OPTIONS",
        headers: {
          Origin: "http://127.0.0.1:8788",
          "Access-Control-Request-Method": "POST",
        },
      }),
      fakeEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://127.0.0.1:8788");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
  });

  test("GET /v1/health includes CORS for the pairing origin", async () => {
    const res = await worker.fetch(
      new Request("http://127.0.0.1:8787/v1/health", {
        headers: { Origin: "http://127.0.0.1:8788" },
      }),
      fakeEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://127.0.0.1:8788");
    expect(await res.json()).toEqual({ ok: true, env: "dev" });
  });

  test("rejects a public https origin", async () => {
    const res = await worker.fetch(
      new Request("http://127.0.0.1:8787/v1/health", {
        headers: { Origin: "https://evil.example" },
      }),
      fakeEnv(),
    );
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});
