import { afterEach, describe, expect, test } from "bun:test";
import worker, { resetSecretOverlay, type Env } from "../src/index.ts";

function unboundEnv(secrets: Record<string, string> = {}): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no such table: provider_profiles");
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
    ...secrets,
  } as unknown as Env;
}

describe("Kilo profile fallback", () => {
  afterEach(() => {
    resetSecretOverlay();
  });

  test("GET /v1/providers returns built-in presets when D1 is missing", async () => {
    const res = await worker.fetch(new Request("https://worker.test/v1/providers"), unboundEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ id: string; secretName: string }> };
    const kilo = body.items.find((item) => item.id === "profile_kilo");
    expect(kilo?.secretName).toBe("KILO_API_KEY");
    expect(body.items.some((item) => item.id === "profile_openai")).toBe(true);
  });

  test("Kilo chat names KILO_API_KEY when the secret is missing", async () => {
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
      unboundEnv(),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("missing_secret");
    expect(text).toContain("KILO_API_KEY");
    expect(text).not.toContain("OPENAI_API_KEY");
  });

  test("unknown provider id does not fall back to OpenAI", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/chat/stream", {
        method: "POST",
        body: JSON.stringify({
          sessionId: "ses_agent_1",
          agentId: "agent_1",
          providerProfileId: "profile_missing",
          teamId: "global",
          messages: [{ role: "user", content: "hello" }],
        }),
      }),
      unboundEnv({ OPENAI_API_KEY: "should-not-be-used" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unknown_provider" });
  });
});
