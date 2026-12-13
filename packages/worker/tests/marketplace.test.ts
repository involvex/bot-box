import { describe, expect, test } from "bun:test";
import {
  SEED_LISTINGS,
  findSeedListing,
  installFromListing,
  nextInstalledAgentId,
  planPluginInstall,
  planSkillInstall,
  pluginInstallForwardBody,
  pluginWorkspacePaths,
  skillInstallForwardBody,
  skillWorkspacePaths,
} from "../src/marketplace.ts";
import worker from "../src/index.ts";

describe("marketplace helpers", () => {
  test("seeds agents, plugins, and skills", () => {
    expect(SEED_LISTINGS.map((item) => item.slug)).toEqual([
      "research-desk",
      "ops-runner",
      "cite-short",
      "queue-safety",
      "workspace-notes",
      "queue-checklist",
    ]);
    expect(findSeedListing("ops-runner")?.title).toBe("Ops runner");
    expect(findSeedListing("cite-short")?.category).toBe("plugins");
    expect(findSeedListing("workspace-notes")?.category).toBe("skills");
  });

  test("install clones a new agent id", () => {
    const listing = findSeedListing("listing_research")!;
    const result = installFromListing(listing, ["agent_1", "agent_2"]);
    expect(result.agent.id).toBe("agent_mkt_research_desk");
    expect(result.agent.label).toBe("Research desk");
    expect(result.agent.providerProfileId).toBe("profile_openai");
    expect(result.agent.workspacePath).toBe("~/BotBox/Agents/agent_mkt_research_desk");
  });

  test("next id suffixes when the slug is already installed", () => {
    expect(nextInstalledAgentId(["agent_mkt_research_desk"], "research-desk")).toBe(
      "agent_mkt_research_desk_2",
    );
  });

  test("plugin install plans workspace paths under .opencode/plugins", () => {
    const listing = findSeedListing("cite-short")!;
    expect(listing.category).toBe("plugins");
    if (listing.category !== "plugins") return;
    expect(pluginWorkspacePaths(listing)[0]).toBe(".opencode/plugins/cite-short/index.ts");
    const planned = planPluginInstall(listing, "agent_1");
    expect(planned.plugin.agentId).toBe("agent_1");
    expect(planned.plugin.paths[0]).toBe(".opencode/plugins/cite-short/index.ts");
    expect(pluginInstallForwardBody(listing, "agent_1").kind).toBe("plugin_install");
  });

  test("skill install plans workspace paths under .opencode/skills", () => {
    const listing = findSeedListing("workspace-notes")!;
    expect(listing.category).toBe("skills");
    if (listing.category !== "skills") return;
    expect(skillWorkspacePaths(listing)[0]).toBe(
      ".opencode/skills/workspace-notes/SKILL.md",
    );
    const planned = planSkillInstall(listing, "agent_1");
    expect(planned.skill.agentId).toBe("agent_1");
    expect(planned.skill.paths[0]).toBe(".opencode/skills/workspace-notes/SKILL.md");
    expect(skillInstallForwardBody(listing, "agent_1").kind).toBe("skill_install");
  });
});

describe("marketplace routes", () => {
  const env = {
    BOTBOX_ENV: "test",
    DB: undefined,
    SESSION_HUB: undefined,
  } as never;

  test("lists seed templates without D1", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { slug: string; category: string }[] };
    expect(body.items.map((item) => item.slug)).toEqual([
      "research-desk",
      "ops-runner",
      "cite-short",
      "queue-safety",
      "workspace-notes",
      "queue-checklist",
    ]);
    expect(body.items.filter((item) => item.category === "plugins")).toHaveLength(2);
    expect(body.items.filter((item) => item.category === "skills")).toHaveLength(2);
  });

  test("gets one listing by slug", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/ops-runner"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { title: string; defaultProviderProfileId: string };
    expect(body.title).toBe("Ops runner");
    expect(body.defaultProviderProfileId).toBe("profile_opencode-local");
  });

  test("gets a plugin listing with files", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/cite-short"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      category: string;
      files: { path: string }[];
    };
    expect(body.category).toBe("plugins");
    expect(body.files.map((file) => file.path)).toContain("index.ts");
  });

  test("gets a skill listing with SKILL.md", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/workspace-notes"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      category: string;
      files: { path: string }[];
    };
    expect(body.category).toBe("skills");
    expect(body.files.map((file) => file.path)).toContain("SKILL.md");
  });

  test("install returns a cloned agent", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/research-desk/install", {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      listingId: string;
      agent: { id: string; label: string };
    };
    expect(body.listingId).toBe("listing_research");
    expect(body.agent.id).toBe("agent_mkt_research_desk");
    expect(body.agent.label).toBe("Research desk");
  });

  test("plugin install requires agentId", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/cite-short/install", {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("agent_id_required");
  });

  test("skill install requires agentId", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/workspace-notes/install", {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("agent_id_required");
  });

  test("plugin install forwards to the runner", async () => {
    const forwarded: string[] = [];
    const envWithHub = fakeHubEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/cite-short/install", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1" }),
      }),
      envWithHub,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      plugin: { slug: string; agentId: string; paths: string[] };
    };
    expect(body.plugin.slug).toBe("cite-short");
    expect(body.plugin.agentId).toBe("agent_1");
    expect(body.plugin.paths[0]).toBe(".opencode/plugins/cite-short/index.ts");
    expect(forwarded).toHaveLength(1);
    expect(JSON.parse(forwarded[0]!).kind).toBe("plugin_install");
  });

  test("skill install forwards to the runner", async () => {
    const forwarded: string[] = [];
    const envWithHub = fakeHubEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/workspace-notes/install", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1" }),
      }),
      envWithHub,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      skill: { slug: string; agentId: string; paths: string[] };
    };
    expect(body.skill.slug).toBe("workspace-notes");
    expect(body.skill.agentId).toBe("agent_1");
    expect(body.skill.paths[0]).toBe(".opencode/skills/workspace-notes/SKILL.md");
    expect(forwarded).toHaveLength(1);
    expect(JSON.parse(forwarded[0]!).kind).toBe("skill_install");
  });

  test("plugin install is 503 when the runner is offline", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/cite-short/install", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1" }),
      }),
      fakeHubEnv([], 503),
    );
    expect(res.status).toBe(503);
  });

  test("missing listing is 404", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/nope"),
      env,
    );
    expect(res.status).toBe(404);
  });
});

function fakeHubEnv(forwarded: string[], forwardStatus: number) {
  return {
    BOTBOX_ENV: "test",
    DB: undefined,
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
  } as never;
}
