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

  test("accepts a plugin listing with files", () => {
    expect(
      isMarketplaceListing({
        id: "listing_plugin_cite",
        slug: "cite-short",
        title: "Cite short",
        summary: "Short citations",
        category: "plugins",
        files: [{ path: "index.ts", content: "export default {}" }],
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  test("accepts a skill listing with SKILL.md", () => {
    expect(
      isMarketplaceListing({
        id: "listing_skill_notes",
        slug: "workspace-notes",
        title: "Workspace notes",
        summary: "Keep a short notes file",
        category: "skills",
        files: [
          {
            path: "SKILL.md",
            content: "---\nname: Workspace notes\ndescription: Keep notes\n---\n\nWrite notes.\n",
          },
        ],
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  test("rejects plugins without files", () => {
    expect(
      isMarketplaceListing({
        id: "x",
        slug: "x",
        title: "x",
        summary: "x",
        category: "plugins",
        files: "nope",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });

  test("rejects unknown category", () => {
    expect(
      isMarketplaceListing({
        id: "x",
        slug: "x",
        title: "x",
        summary: "x",
        category: "review",
        instructions: "",
        defaultProviderProfileId: "profile_openai",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(false);
  });
});
