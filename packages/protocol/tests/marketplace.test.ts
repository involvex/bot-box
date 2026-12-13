import { describe, expect, test } from "bun:test";
import {
  isMarketplaceListing,
  isMarketplaceSubmission,
  isMarketplaceSubmitRequest,
} from "../src/index.ts";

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

describe("marketplace submission shape", () => {
  test("accepts a pending agent submission", () => {
    expect(
      isMarketplaceSubmission({
        id: "sub_1",
        slug: "desk-notes",
        title: "Desk notes",
        summary: "Short desk",
        category: "agents",
        instructions: "Keep notes.",
        defaultProviderProfileId: "profile_openai",
        status: "pending",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });

  test("accepts a plugin submit request", () => {
    expect(
      isMarketplaceSubmitRequest({
        slug: "cite-lite",
        title: "Cite lite",
        summary: "Lite cites",
        category: "plugins",
        files: [{ path: "index.ts", content: "export default {}" }],
      }),
    ).toBe(true);
  });

  test("rejects submit without slug", () => {
    expect(
      isMarketplaceSubmitRequest({
        slug: "",
        title: "x",
        summary: "x",
        category: "agents",
        instructions: "x",
        defaultProviderProfileId: "profile_openai",
      }),
    ).toBe(false);
  });
});
