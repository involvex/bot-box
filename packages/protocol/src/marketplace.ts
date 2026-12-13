/** Marketplace listings. Agent templates clone agents; plugins materialize under the runner workspace. */

export type MarketplaceAgentListing = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "agents";
  instructions: string;
  defaultProviderProfileId: string;
  createdAt: string;
};

export type MarketplacePluginFile = {
  /** Path relative to `.opencode/plugins/<slug>/`. */
  path: string;
  content: string;
};

export type MarketplacePluginListing = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "plugins";
  files: MarketplacePluginFile[];
  createdAt: string;
};

export type MarketplaceListing = MarketplaceAgentListing | MarketplacePluginListing;

export type MarketplaceInstallResult = {
  listingId: string;
  agent: {
    id: string;
    label: string;
    providerProfileId: string;
    workspacePath: string;
  };
};

export type MarketplacePluginInstallResult = {
  listingId: string;
  plugin: {
    id: string;
    slug: string;
    label: string;
    agentId: string;
    paths: string[];
  };
};

export function isMarketplacePluginFile(value: unknown): value is MarketplacePluginFile {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.path === "string" && typeof row.content === "string" && row.path.length > 0;
}

export function isMarketplaceListing(value: unknown): value is MarketplaceListing {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    typeof row.slug !== "string" ||
    typeof row.title !== "string" ||
    typeof row.summary !== "string" ||
    typeof row.createdAt !== "string"
  ) {
    return false;
  }
  if (row.category === "agents") {
    return (
      typeof row.instructions === "string" && typeof row.defaultProviderProfileId === "string"
    );
  }
  if (row.category === "plugins") {
    return Array.isArray(row.files) && row.files.every(isMarketplacePluginFile);
  }
  return false;
}
