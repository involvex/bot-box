import { describe, expect, test } from "bun:test";
import {
  SEED_LISTINGS,
  findSeedListing,
  installFromListing,
  nextInstalledAgentId,
} from "../src/marketplace.ts";
import worker from "../src/index.ts";

describe("marketplace helpers", () => {
  test("seeds research and ops listings", () => {
    expect(SEED_LISTINGS.map((item) => item.slug)).toEqual(["research-desk", "ops-runner"]);
    expect(findSeedListing("ops-runner")?.title).toBe("Ops runner");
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
    const body = (await res.json()) as { items: { slug: string }[] };
    expect(body.items.map((item) => item.slug)).toEqual(["research-desk", "ops-runner"]);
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

  test("install returns a cloned agent", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/research-desk/install", {
        method: "POST",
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

  test("missing listing is 404", async () => {
    const res = await worker.fetch(
      new Request("http://localhost/v1/marketplace/listings/nope"),
      env,
    );
    expect(res.status).toBe(404);
  });
});
