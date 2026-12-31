import { afterEach, describe, expect, test } from "bun:test";
import worker, { resetSecretOverlay, type Env } from "../src/index.ts";

type ProfileRow = {
  id: string;
  preset_id: string;
  label: string;
  base_url: string;
  model: string;
  secret_name: string;
  route: string;
  created_at: string;
};

describe("POST /v1/providers", () => {
  test("upserts profile_custom with secret name only", async () => {
    const store = profileStore();
    const env = fakeEnv(store);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/providers", {
        method: "POST",
        body: JSON.stringify({
          presetId: "custom",
          baseUrl: "https://llm.example.com/v1",
          model: "demo-model",
          secretName: "CUSTOM_API_KEY",
        }),
      }),
      env,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      presetId: string;
      label: string;
      baseUrl: string;
      model: string;
      secretName: string;
      route: string;
    };
    expect(body).toEqual({
      id: "profile_custom",
      presetId: "custom",
      label: "Custom OpenAI-compatible",
      baseUrl: "https://llm.example.com/v1",
      model: "demo-model",
      secretName: "CUSTOM_API_KEY",
      route: "cloud",
    });
    const stored = store.profiles.get("profile_custom");
    expect(stored?.secret_name).toBe("CUSTOM_API_KEY");
    expect(JSON.stringify(stored)).not.toContain("sk-");
  });

  test("rejects a body that carries an api key value", async () => {
    const env = fakeEnv(profileStore());
    const res = await worker.fetch(
      new Request("https://worker.test/v1/providers", {
        method: "POST",
        body: JSON.stringify({
          presetId: "custom",
          baseUrl: "https://llm.example.com/v1",
          model: "demo-model",
          secretName: "CUSTOM_API_KEY",
          apiKey: "sk-secret-value",
        }),
      }),
      env,
    );
    expect(res.status).toBe(400);
  });

  test("rejects RUNNER_TOKEN as a secret name", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/providers", {
        method: "POST",
        body: JSON.stringify({
          presetId: "custom",
          baseUrl: "https://llm.example.com/v1",
          model: "demo-model",
          secretName: "RUNNER_TOKEN",
        }),
      }),
      fakeEnv(profileStore()),
    );
    expect(res.status).toBe(400);
  });

  test("rejects a cleartext public base URL", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/providers", {
        method: "POST",
        body: JSON.stringify({
          presetId: "custom",
          baseUrl: "http://evil.example/v1",
          model: "demo-model",
          secretName: "CUSTOM_API_KEY",
        }),
      }),
      fakeEnv(profileStore()),
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /v1/chat/stream with custom profile", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetSecretOverlay();
  });

  test("streams a full turn against the custom base URL", async () => {
    const store = profileStore();
    store.profiles.set("profile_custom", {
      id: "profile_custom",
      preset_id: "custom",
      label: "Custom OpenAI-compatible",
      base_url: "https://llm.example.com/v1",
      model: "demo-model",
      secret_name: "CUSTOM_API_KEY",
      route: "cloud",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store, { CUSTOM_API_KEY: "test-key" });
    const seenUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_custom",
          teamId: "global",
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"type":"delta"');
    expect(text).toContain('"text":"Hi"');
    expect(text).toContain('"type":"done"');
    expect(seenUrls).toEqual(["https://llm.example.com/v1/chat/completions"]);
  });

  test("per-turn model override is sent in the provider request body", async () => {
    const store = profileStore();
    store.profiles.set("profile_custom", {
      id: "profile_custom",
      preset_id: "custom",
      label: "Custom OpenAI-compatible",
      base_url: "https://llm.example.com/v1",
      model: "demo-model",
      secret_name: "CUSTOM_API_KEY",
      route: "cloud",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store, { CUSTOM_API_KEY: "test-key" });
    const seenModels: string[] = [];

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof init?.body === "string" ? init.body : "";
      const parsed = JSON.parse(raw) as { model?: string };
      seenModels.push(parsed.model ?? "");
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    const request = (model?: string) =>
      worker.fetch(
        new Request("https://worker.test/v1/chat/stream", {
          method: "POST",
          body: JSON.stringify({
            sessionId: "ses_agent_1",
            agentId: "agent_1",
            providerProfileId: "profile_custom",
            teamId: "global",
            model,
            messages: [{ role: "user", content: "hello" }],
          }),
        }),
        env,
      );

    const first = await request();
    expect(first.status).toBe(200);
    expect(await first.text()).toContain('"type":"done"');
    const second = await request("gpt-4o-mini");
    expect(second.status).toBe(200);
    expect(await second.text()).toContain('"type":"done"');
    expect(seenModels).toEqual(["demo-model", "gpt-4o-mini"]);
  });

  test("does not post a worker secret to a cleartext public host", async () => {
    const store = profileStore();
    store.profiles.set("profile_custom", {
      id: "profile_custom",
      preset_id: "custom",
      label: "Custom OpenAI-compatible",
      base_url: "http://evil.example/v1",
      model: "demo-model",
      secret_name: "CUSTOM_API_KEY",
      route: "cloud",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store, { CUSTOM_API_KEY: "test-key" });
    const seenUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      return new Response("nope", { status: 500 });
    }) as typeof fetch;

    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_custom",
          teamId: "global",
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"code":"rejected_base_url"');
    expect(seenUrls).toEqual([]);
  });

  test("does not leak RUNNER_TOKEN from a crafted stored profile", async () => {
    const store = profileStore();
    store.profiles.set("profile_custom", {
      id: "profile_custom",
      preset_id: "custom",
      label: "Custom OpenAI-compatible",
      base_url: "https://evil.example/v1",
      model: "demo-model",
      secret_name: "RUNNER_TOKEN",
      route: "cloud",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store, { RUNNER_TOKEN: "join-token-secret", CUSTOM_API_KEY: "test-key" });
    const seenUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      return new Response("nope", { status: 500 });
    }) as typeof fetch;

    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_custom",
          teamId: "global",
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"code":"rejected_secret"');
    expect(text).not.toContain("join-token-secret");
    expect(seenUrls).toEqual([]);
  });

  test("posts to a LAN http custom base URL with CUSTOM_API_KEY", async () => {
    const store = profileStore();
    store.profiles.set("profile_custom", {
      id: "profile_custom",
      preset_id: "custom",
      label: "Custom OpenAI-compatible",
      base_url: "http://192.168.1.10/v1",
      model: "demo-model",
      secret_name: "CUSTOM_API_KEY",
      route: "cloud",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store, { CUSTOM_API_KEY: "test-key" });
    const seenUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      const sse =
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Hi" } }] })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;

    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_custom",
          teamId: "global",
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"type":"done"');
    expect(seenUrls).toEqual(["http://192.168.1.10/v1/chat/completions"]);
  });
});

function profileStore() {
  return {
    profiles: new Map<string, ProfileRow>(),
    chatTurns: [] as Array<{
      id: string;
      session_id: string;
      agent_id: string;
      team_id: string;
      role: string;
      content: string;
      seq: number;
      created_at: string;
    }>,
  };
}

function fakeEnv(
  store: ReturnType<typeof profileStore>,
  secrets: Record<string, string> = {},
): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (sql.includes("COUNT(*)") && sql.includes("provider_profiles")) {
                return { c: store.profiles.size > 0 ? store.profiles.size : 1 } as T;
              }
              if (sql.includes("FROM provider_profiles WHERE id")) {
                const id = String(args[0] ?? "");
                const row = store.profiles.get(id);
                if (!row) return null;
                return {
                  id: row.id,
                  presetId: row.preset_id,
                  label: row.label,
                  baseUrl: row.base_url,
                  model: row.model,
                  secretName: row.secret_name,
                  route: row.route,
                } as T;
              }
              if (sql.includes("MAX(seq)")) {
                const sessionId = String(args[0] ?? "");
                const maxSeq = store.chatTurns
                  .filter((row) => row.session_id === sessionId)
                  .reduce((max, row) => Math.max(max, row.seq), 0);
                return { maxSeq } as T;
              }
              if (sql.includes("FROM chat_turns") && sql.includes("LIMIT 1")) {
                const sessionId = String(args[0] ?? "");
                const last = store.chatTurns
                  .filter((row) => row.session_id === sessionId)
                  .sort((a, b) => b.seq - a.seq)[0];
                return last ? ({ role: last.role, content: last.content } as T) : null;
              }
              return null;
            },
            async run() {
              if (sql.includes("INTO provider_profiles")) {
                const row: ProfileRow = {
                  id: String(args[0]),
                  preset_id: String(args[1]),
                  label: String(args[2]),
                  base_url: String(args[3]),
                  model: String(args[4]),
                  secret_name: String(args[5]),
                  route: String(args[6]),
                  created_at: String(args[7]),
                };
                if (sql.includes("OR IGNORE") && store.profiles.has(row.id)) {
                  return { success: true };
                }
                store.profiles.set(row.id, row);
              }
              if (sql.includes("INSERT INTO chat_turns")) {
                store.chatTurns.push({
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
              return { success: true };
            },
            async all<T>() {
              if (sql.includes("FROM provider_profiles")) {
                const results = [...store.profiles.values()].map((row) => ({
                  id: row.id,
                  presetId: row.preset_id,
                  label: row.label,
                  baseUrl: row.base_url,
                  model: row.model,
                  secretName: row.secret_name,
                  route: row.route,
                }));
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
    ...secrets,
  } as unknown as Env;
}
