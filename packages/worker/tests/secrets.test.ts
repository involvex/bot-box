import { afterEach, describe, expect, test } from "bun:test";
import worker, { resetSecretOverlay, type Env } from "../src/index.ts";

function fakeHub() {
  const store = new Map<string, Record<string, string>>();
  return {
    idFromName(name: string) {
      return name;
    },
    get(id: string) {
      return {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          const method =
            init?.method ??
            (typeof input === "object" && !(input instanceof URL) ? input.method : "GET");
          if (!url.includes("/provider-secrets")) {
            return new Response(JSON.stringify({ ok: true }));
          }
          const values = store.get(id) ?? {};
          if (method === "GET") {
            return Response.json({ values });
          }
          const raw =
            init?.body ??
            (typeof input === "object" && !(input instanceof URL) ? await input.text() : "");
          const body = JSON.parse(String(raw || "{}")) as { name?: string; value?: string };
          if (body.name && body.value) {
            values[body.name] = body.value;
            store.set(id, values);
          }
          return Response.json({ ok: true, name: body.name, set: true });
        },
      };
    },
  };
}

function fakeEnv(): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no such table: provider_profiles");
      },
    },
    SESSION_HUB: fakeHub(),
    BOTBOX_ENV: "test",
  } as unknown as Env;
}

describe("/v1/secrets", () => {
  afterEach(() => {
    resetSecretOverlay();
  });

  test("GET lists allowlisted names without values", async () => {
    const res = await worker.fetch(new Request("https://worker.test/v1/secrets"), fakeEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ name: string; set: boolean }> };
    expect(body.items.map((item) => item.name)).toEqual([
      "OPENAI_API_KEY",
      "KILO_API_KEY",
      "GEMINI_API_KEY",
      "XAI_API_KEY",
      "CUSTOM_API_KEY",
    ]);
    expect(JSON.stringify(body)).not.toContain("sk-");
    expect(body.items.every((item) => item.set === false)).toBe(true);
  });

  test("PUT stores a key and chat uses the overlay", async () => {
    const env = fakeEnv();
    const saved = await worker.fetch(
      new Request("https://worker.test/v1/secrets", {
        method: "PUT",
        body: JSON.stringify({ name: "KILO_API_KEY", value: "kilo-test-secret" }),
      }),
      env,
    );
    expect(saved.status).toBe(200);
    const savedBody = await saved.text();
    expect(savedBody).toContain('"set":true');
    expect(savedBody).not.toContain("kilo-test-secret");

    const listed = await worker.fetch(new Request("https://worker.test/v1/secrets"), env);
    const listedBody = await listed.text();
    expect(listedBody).toContain('"name":"KILO_API_KEY"');
    expect(listedBody).toContain('"set":true');
    expect(listedBody).not.toContain("kilo-test-secret");

    const originalFetch = globalThis.fetch;
    const seenAuth: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get("authorization") ?? "");
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    try {
      const res = await worker.fetch(
        new Request("https://worker.test/v1/chat/stream", {
          method: "POST",
          body: JSON.stringify({
            sessionId: "ses_agent_1",
            agentId: "agent_1",
            providerProfileId: "profile_kilo",
            teamId: "global",
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
        env,
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain('"type":"done"');
      expect(text).not.toContain("kilo-test-secret");
      expect(seenAuth).toEqual(["Bearer kilo-test-secret"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("rejects RUNNER_TOKEN", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/secrets", {
        method: "PUT",
        body: JSON.stringify({ name: "RUNNER_TOKEN", value: "join-token" }),
      }),
      fakeEnv(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "rejected_secret" });
  });
});
