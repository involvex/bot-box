import { describe, expect, test } from "bun:test";
import {
  SEED_LISTINGS,
  approveSubmission,
  createSubmission,
  findSeedListing,
  installFromListing,
  nextInstalledAgentId,
  planPluginInstall,
  planSkillInstall,
  pluginInstallForwardBody,
  pluginWorkspacePaths,
  rejectSubmission,
  resetMemoryMarketplace,
  skillInstallForwardBody,
  skillWorkspacePaths,
} from "../src/marketplace.ts";
import worker from "../src/index.ts";

function clearMemory() {
  resetMemoryMarketplace();
}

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
    expect(skillWorkspacePaths(listing)[0]).toBe(".opencode/skills/workspace-notes/SKILL.md");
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
    const res = await worker.fetch(new Request("http://localhost/v1/marketplace/listings"), env);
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

describe("marketplace review queue", () => {
  const operatorToken = "test-operator-token";
  const env = {
    BOTBOX_ENV: "test",
    BOTBOX_OPERATOR_TOKEN: operatorToken,
    DB: undefined,
    SESSION_HUB: undefined,
  } as never;
  const operatorHeaders = {
    authorization: `Bearer ${operatorToken}`,
    "content-type": "application/json",
  };

  test("createSubmission builds a pending agent row", () => {
    const submission = createSubmission({
      slug: "desk-notes",
      title: "Desk notes",
      summary: "Short desk",
      category: "agents",
      instructions: "Keep notes.",
      defaultProviderProfileId: "profile_openai",
    });
    expect(submission.status).toBe("pending");
    expect(submission.category).toBe("agents");
    expect(approveSubmission(submission).listing.slug).toBe("desk-notes");
    expect(rejectSubmission(submission).status).toBe("rejected");
  });

  test("submit → list pending → approve promotes listing", async () => {
    clearMemory();
    const submit = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions", {
        method: "POST",
        headers: operatorHeaders,
        body: JSON.stringify({
          slug: "cite-lite",
          title: "Cite lite",
          summary: "Lite cites",
          category: "plugins",
          files: [{ path: "index.ts", content: "export default {}" }],
        }),
      }),
      env,
    );
    expect(submit.status).toBe(201);
    const created = (await submit.json()) as { id: string; status: string };
    expect(created.status).toBe("pending");

    const pending = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions?status=pending"),
      env,
    );
    expect(pending.status).toBe(200);
    const pendingBody = (await pending.json()) as { items: { id: string }[] };
    expect(pendingBody.items.some((item) => item.id === created.id)).toBe(true);

    const approve = await worker.fetch(
      new Request(`http://localhost/v1/marketplace/submissions/${created.id}/approve`, {
        method: "POST",
        headers: operatorHeaders,
        body: "{}",
      }),
      env,
    );
    expect(approve.status).toBe(200);
    const approved = (await approve.json()) as {
      listing: { slug: string; category: string };
      submission: { status: string };
    };
    expect(approved.submission.status).toBe("approved");
    expect(approved.listing.slug).toBe("cite-lite");
    expect(approved.listing.category).toBe("plugins");

    const listings = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/cite-lite"),
      env,
    );
    expect(listings.status).toBe(200);
  });

  test("reject marks submission rejected", async () => {
    clearMemory();
    const submit = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions", {
        method: "POST",
        headers: operatorHeaders,
        body: JSON.stringify({
          slug: "queue-lite",
          title: "Queue lite",
          summary: "Lite queue skill",
          category: "skills",
          files: [
            {
              path: "SKILL.md",
              content: "---\nname: Queue lite\ndescription: Lite\n---\n\nWait on queue.\n",
            },
          ],
        }),
      }),
      env,
    );
    const created = (await submit.json()) as { id: string };
    const reject = await worker.fetch(
      new Request(`http://localhost/v1/marketplace/submissions/${created.id}/reject`, {
        method: "POST",
        headers: operatorHeaders,
        body: "{}",
      }),
      env,
    );
    expect(reject.status).toBe(200);
    const body = (await reject.json()) as { status: string };
    expect(body.status).toBe("rejected");
  });

  test("submit rejects seed slug collision", async () => {
    clearMemory();
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions", {
        method: "POST",
        headers: operatorHeaders,
        body: JSON.stringify({
          slug: "research-desk",
          title: "Dup",
          summary: "Dup",
          category: "agents",
          instructions: "x",
          defaultProviderProfileId: "profile_openai",
        }),
      }),
      env,
    );
    expect(res.status).toBe(409);
  });

  test("unauthenticated approve returns 401 while list and install stay open", async () => {
    clearMemory();
    const submit = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions", {
        method: "POST",
        headers: operatorHeaders,
        body: JSON.stringify({
          slug: "auth-lite",
          title: "Auth lite",
          summary: "Needs operator token",
          category: "agents",
          instructions: "Keep notes.",
          defaultProviderProfileId: "profile_openai",
        }),
      }),
      env,
    );
    expect(submit.status).toBe(201);
    const created = (await submit.json()) as { id: string };

    const denied = await worker.fetch(
      new Request(`http://localhost/v1/marketplace/submissions/${created.id}/approve`, {
        method: "POST",
        body: "{}",
      }),
      env,
    );
    expect(denied.status).toBe(401);

    const pending = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions?status=pending"),
      env,
    );
    expect(pending.status).toBe(200);

    const listings = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings"),
      env,
    );
    expect(listings.status).toBe(200);

    const install = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/research-desk/install", {
        method: "POST",
        body: JSON.stringify({}),
      }),
      env,
    );
    expect(install.status).toBe(201);
  });

  test("missing operator token fails closed", async () => {
    clearMemory();
    const closedEnv = {
      BOTBOX_ENV: "test",
      DB: undefined,
      SESSION_HUB: undefined,
    } as never;
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/submissions", {
        method: "POST",
        headers: operatorHeaders,
        body: JSON.stringify({
          slug: "closed-lite",
          title: "Closed",
          summary: "Closed",
          category: "agents",
          instructions: "x",
          defaultProviderProfileId: "profile_openai",
        }),
      }),
      closedEnv,
    );
    expect(res.status).toBe(401);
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
