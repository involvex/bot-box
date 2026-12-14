import { beforeEach, describe, expect, test } from "bun:test";
import worker, { type Env } from "../src/index.ts";
import { resetMemoryAgents } from "../src/agents.ts";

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

type AgentRow = {
  id: string;
  label: string;
  provider_profile_id: string;
  workspace_path: string;
  created_at: string;
};

describe("POST /v1/agents", () => {
  beforeEach(() => {
    resetMemoryAgents();
  });

  test("creates an agent with a known provider profile", async () => {
    const store = agentStore();
    seedOpenAi(store);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/agents", {
        method: "POST",
        body: JSON.stringify({
          label: "Research",
          providerProfileId: "profile_openai",
        }),
      }),
      fakeEnv(store),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      label: string;
      providerProfileId: string;
      workspacePath: string;
    };
    expect(body.label).toBe("Research");
    expect(body.providerProfileId).toBe("profile_openai");
    expect(body.id.startsWith("agent_")).toBe(true);
    expect(body.workspacePath).toBe(`~/BotBox/Agents/${body.id}`);
    expect(store.agents.has(body.id)).toBe(true);
  });

  test("rejects an unknown provider profile", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/v1/agents", {
        method: "POST",
        body: JSON.stringify({
          label: "Research",
          providerProfileId: "profile_missing",
        }),
      }),
      fakeEnv(agentStore()),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe("unknown_provider_profile");
  });
});

describe("PATCH /v1/agents/:id", () => {
  beforeEach(() => {
    resetMemoryAgents();
  });

  test("renames an agent", async () => {
    const store = agentStore();
    seedOpenAi(store);
    store.agents.set("agent_1", {
      id: "agent_1",
      label: "Primary",
      provider_profile_id: "profile_openai",
      workspace_path: "~/BotBox/Agents/agent_1",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const res = await worker.fetch(
      new Request("https://worker.test/v1/agents/agent_1", {
        method: "PATCH",
        body: JSON.stringify({ label: "Desk" }),
      }),
      fakeEnv(store),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      id: string;
      label: string;
      providerProfileId: string;
      workspacePath: string;
    };
    expect(body.id).toBe("agent_1");
    expect(body.label).toBe("Desk");
    expect(body.providerProfileId).toBe("profile_openai");
    expect(store.agents.get("agent_1")?.label).toBe("Desk");
  });
});

describe("DELETE /v1/agents/:id", () => {
  beforeEach(() => {
    resetMemoryAgents();
  });

  test("deletes an agent and cleans related rows", async () => {
    const store = agentStore();
    seedOpenAi(store);
    store.agents.set("agent_2", {
      id: "agent_2",
      label: "Research",
      provider_profile_id: "profile_openai",
      workspace_path: "~/BotBox/Agents/agent_2",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    store.plugins.add("agent_2");
    store.skills.add("agent_2");
    store.workspaces.add("agent_2");

    const res = await worker.fetch(
      new Request("https://worker.test/v1/agents/agent_2", { method: "DELETE" }),
      fakeEnv(store),
    );
    expect(res.status).toBe(200);
    expect(store.agents.has("agent_2")).toBe(false);
    expect(store.plugins.has("agent_2")).toBe(false);
    expect(store.skills.has("agent_2")).toBe(false);
    expect(store.workspaces.has("agent_2")).toBe(false);
  });

  test("second delete returns 404", async () => {
    const store = agentStore();
    seedOpenAi(store);
    store.agents.set("agent_2", {
      id: "agent_2",
      label: "Research",
      provider_profile_id: "profile_openai",
      workspace_path: "~/BotBox/Agents/agent_2",
      created_at: "2026-01-01T00:00:00.000Z",
    });
    const env = fakeEnv(store);
    const first = await worker.fetch(
      new Request("https://worker.test/v1/agents/agent_2", { method: "DELETE" }),
      env,
    );
    expect(first.status).toBe(200);
    const second = await worker.fetch(
      new Request("https://worker.test/v1/agents/agent_2", { method: "DELETE" }),
      env,
    );
    expect(second.status).toBe(404);
  });
});

function agentStore() {
  return {
    profiles: new Map<string, ProfileRow>(),
    agents: new Map<string, AgentRow>(),
    plugins: new Set<string>(),
    skills: new Set<string>(),
    workspaces: new Set<string>(),
  };
}

function seedOpenAi(store: ReturnType<typeof agentStore>) {
  store.profiles.set("profile_openai", {
    id: "profile_openai",
    preset_id: "openai",
    label: "OpenAI",
    base_url: "https://api.openai.com/v1",
    model: "gpt-4.1",
    secret_name: "OPENAI_API_KEY",
    route: "cloud",
    created_at: "2026-01-01T00:00:00.000Z",
  });
}

function fakeEnv(store: ReturnType<typeof agentStore>): Env {
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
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
              if (sql.includes("FROM agents WHERE id")) {
                const id = String(args[0] ?? "");
                const row = store.agents.get(id);
                if (!row) return null;
                if (sql.includes("provider_profile_id as providerProfileId")) {
                  return {
                    id: row.id,
                    label: row.label,
                    providerProfileId: row.provider_profile_id,
                    workspacePath: row.workspace_path,
                  } as T;
                }
                return { id: row.id } as T;
              }
              if (sql.includes("COUNT(*)") && sql.includes("provider_profiles")) {
                return { c: store.profiles.size } as T;
              }
              return null;
            },
            async run() {
              if (sql.includes("INSERT INTO agents")) {
                const row: AgentRow = {
                  id: String(args[0]),
                  label: String(args[1]),
                  provider_profile_id: String(args[2]),
                  workspace_path: String(args[3]),
                  created_at: String(args[4]),
                };
                store.agents.set(row.id, row);
              }
              if (sql.includes("UPDATE agents SET")) {
                const id = String(args[3]);
                const existing = store.agents.get(id);
                if (existing) {
                  store.agents.set(id, {
                    ...existing,
                    label: String(args[0]),
                    provider_profile_id: String(args[1]),
                    workspace_path: String(args[2]),
                  });
                }
              }
              if (sql.includes("DELETE FROM agent_plugins")) {
                store.plugins.delete(String(args[0]));
              }
              if (sql.includes("DELETE FROM agent_skills")) {
                store.skills.delete(String(args[0]));
              }
              if (sql.includes("DELETE FROM workspaces")) {
                store.workspaces.delete(String(args[0]));
              }
              if (sql.includes("DELETE FROM agents")) {
                store.agents.delete(String(args[0]));
              }
              return { success: true };
            },
            async all<T>() {
              if (sql.includes("SELECT id FROM agents")) {
                return {
                  results: [...store.agents.keys()].map((id) => ({ id })) as T[],
                };
              }
              if (sql.includes("FROM agents ORDER BY")) {
                const results = [...store.agents.values()]
                  .sort((a, b) => a.created_at.localeCompare(b.created_at))
                  .map((row) => ({
                    id: row.id,
                    label: row.label,
                    providerProfileId: row.provider_profile_id,
                    workspacePath: row.workspace_path,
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
  } as unknown as Env;
}
