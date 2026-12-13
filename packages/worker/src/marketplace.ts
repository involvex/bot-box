/** Marketplace: agent templates + OpenCode-style plugins written into the runner workspace. */

import type {
  MarketplaceListing,
  MarketplacePluginFile,
  MarketplacePluginInstallResult,
  MarketplaceInstallResult,
} from "@botbox/protocol";
import { assertAgentId, assertWorkspaceRelative } from "@botbox/protocol";

export type { MarketplaceListing, MarketplacePluginInstallResult, MarketplaceInstallResult };

const CITE_PLUGIN_INDEX = `import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "botbox-cite-short",
  setup(ctx) {
    ctx.session.hook("context", (event) => {
      event.system.push({
        type: "text",
        text: "Prefer short citations and keep notes inside the agent workspace.",
      });
    });
  },
});
`;

const SAFETY_PLUGIN_INDEX = `import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "botbox-queue-safety",
  setup(ctx) {
    ctx.session.hook("context", (event) => {
      event.system.push({
        type: "text",
        text: "Never invent credentials. Route risky shell or edit steps through the approval queue.",
      });
    });
  },
});
`;

export const SEED_LISTINGS: MarketplaceListing[] = [
  {
    id: "listing_research",
    slug: "research-desk",
    title: "Research desk",
    summary: "Summarize sources and keep a short research log in the agent workspace.",
    category: "agents",
    instructions:
      "You are a research desk. Prefer short cites, keep a running notes file, and ask before writing outside the workspace.",
    defaultProviderProfileId: "profile_openai",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "listing_ops",
    slug: "ops-runner",
    title: "Ops runner",
    summary: "Draft shell-safe checklists and queue approval-gated tasks for a local runner.",
    category: "agents",
    instructions:
      "You are an ops runner. Propose checklists, never invent credentials, and route risky steps through the approval queue.",
    defaultProviderProfileId: "profile_opencode-local",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "listing_plugin_cite",
    slug: "cite-short",
    title: "Cite short",
    summary: "OpenCode plugin that nudges the session toward short citations in the workspace.",
    category: "plugins",
    files: [
      { path: "index.ts", content: CITE_PLUGIN_INDEX },
      {
        path: "README.md",
        content:
          "# Cite short\n\nBot-Box marketplace plugin. Loaded from `.opencode/plugins/cite-short/`.\n",
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "listing_plugin_safety",
    slug: "queue-safety",
    title: "Queue safety",
    summary: "OpenCode plugin that reminds the agent to use the approval queue for risky steps.",
    category: "plugins",
    files: [
      { path: "index.ts", content: SAFETY_PLUGIN_INDEX },
      {
        path: "README.md",
        content:
          "# Queue safety\n\nBot-Box marketplace plugin. Loaded from `.opencode/plugins/queue-safety/`.\n",
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

function parseFilesJson(raw: unknown): MarketplacePluginFile[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is MarketplacePluginFile =>
          !!item &&
          typeof item === "object" &&
          typeof (item as MarketplacePluginFile).path === "string" &&
          typeof (item as MarketplacePluginFile).content === "string",
      )
      .map((item) => ({ path: item.path, content: item.content }));
  } catch {
    return [];
  }
}

export function listingFromRow(row: Record<string, unknown>): MarketplaceListing {
  const category = String(row.category ?? "agents");
  const base = {
    id: String(row.id ?? ""),
    slug: String(row.slug ?? ""),
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
  };
  if (category === "plugins") {
    return {
      ...base,
      category: "plugins",
      files: parseFilesJson(row.filesJson ?? row.files_json ?? "[]"),
    };
  }
  return {
    ...base,
    category: "agents",
    instructions: String(row.instructions ?? ""),
    defaultProviderProfileId: String(
      row.defaultProviderProfileId ?? row.default_provider_profile_id ?? "",
    ),
  };
}

export function findSeedListing(idOrSlug: string): MarketplaceListing | undefined {
  return SEED_LISTINGS.find((item) => item.id === idOrSlug || item.slug === idOrSlug);
}

export function nextInstalledAgentId(existingIds: string[], slug: string): string {
  const base = `agent_mkt_${slug.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`;
  if (!existingIds.includes(base)) return base;
  let n = 2;
  while (existingIds.includes(`${base}_${n}`)) {
    n += 1;
  }
  return `${base}_${n}`;
}

export function installFromListing(
  listing: MarketplaceListing,
  existingIds: string[],
): MarketplaceInstallResult {
  if (listing.category !== "agents") {
    throw new Error("not an agent listing");
  }
  const id = nextInstalledAgentId(existingIds, listing.slug);
  return {
    listingId: listing.id,
    agent: {
      id,
      label: listing.title,
      providerProfileId: listing.defaultProviderProfileId,
      workspacePath: `~/BotBox/Agents/${id}`,
    },
  };
}

/** Workspace-relative paths written under `.opencode/plugins/<slug>/`. */
export function pluginWorkspacePaths(
  listing: Extract<MarketplaceListing, { category: "plugins" }>,
): string[] {
  return listing.files.map((file) => {
    const rel = assertWorkspaceRelative(file.path);
    return assertWorkspaceRelative(`.opencode/plugins/${listing.slug}/${rel}`);
  });
}

export function planPluginInstall(
  listing: MarketplaceListing,
  agentId: string,
): MarketplacePluginInstallResult {
  if (listing.category !== "plugins") {
    throw new Error("not a plugin listing");
  }
  const id = assertAgentId(agentId);
  const paths = pluginWorkspacePaths(listing);
  return {
    listingId: listing.id,
    plugin: {
      id: listing.id,
      slug: listing.slug,
      label: listing.title,
      agentId: id,
      paths,
    },
  };
}

export function pluginInstallForwardBody(
  listing: Extract<MarketplaceListing, { category: "plugins" }>,
  agentId: string,
): {
  kind: "plugin_install";
  agentId: string;
  slug: string;
  files: MarketplacePluginFile[];
} {
  const id = assertAgentId(agentId);
  for (const file of listing.files) {
    assertWorkspaceRelative(file.path);
  }
  return {
    kind: "plugin_install",
    agentId: id,
    slug: listing.slug,
    files: listing.files,
  };
}

export function seedBindValues(listing: MarketplaceListing): unknown[] {
  if (listing.category === "plugins") {
    return [
      listing.id,
      listing.slug,
      listing.title,
      listing.summary,
      listing.category,
      "",
      "",
      JSON.stringify(listing.files),
      listing.createdAt,
    ];
  }
  return [
    listing.id,
    listing.slug,
    listing.title,
    listing.summary,
    listing.category,
    listing.instructions,
    listing.defaultProviderProfileId,
    "[]",
    listing.createdAt,
  ];
}
