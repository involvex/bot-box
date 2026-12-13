/** Agent-template marketplace (v0). Plugins, skills, and review queues come later. */

export type MarketplaceListing = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "agents";
  instructions: string;
  defaultProviderProfileId: string;
  createdAt: string;
};

export type MarketplaceInstallResult = {
  listingId: string;
  agent: {
    id: string;
    label: string;
    providerProfileId: string;
    workspacePath: string;
  };
};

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
];

export function listingFromRow(row: Record<string, unknown>): MarketplaceListing {
  return {
    id: String(row.id ?? ""),
    slug: String(row.slug ?? ""),
    title: String(row.title ?? ""),
    summary: String(row.summary ?? ""),
    category: "agents",
    instructions: String(row.instructions ?? ""),
    defaultProviderProfileId: String(
      row.defaultProviderProfileId ?? row.default_provider_profile_id ?? "",
    ),
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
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
