import { describe, expect, test } from "bun:test";
import { isMarketplaceListing } from "../src/index.ts";

describe("marketplace listing shape", () => {
  test("accepts a valid agent template", () => {
    expect(
      isMarketplaceListing({
        id: "listing_research",
        slug: "research-desk",
        title: "Research desk",
        summary: "Short research log",
        category: "agents",
        instructions: "Keep notes short.",
        defaultProviderProfileId: "profile_openai",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  test("rejects plugins category in v0", () => {
    expect(
      isMarketplaceListing({
        id: "x",
        slug: "x",
        title: "x",
        summary: "x",
        category: "plugins",
        instructions: "",
        defaultProviderProfileId: "profile_openai",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });
});
