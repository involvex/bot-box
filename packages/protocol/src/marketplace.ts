/** Marketplace listings. Agents clone; plugins/skills materialize under the runner workspace. */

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

export type MarketplacePackageFile = {
  /** Path relative to `.opencode/plugins|skills/<slug>/`. */
  path: string;
  content: string;
};

/** @deprecated Prefer MarketplacePackageFile; kept for existing plugin call sites. */
export type MarketplacePluginFile = MarketplacePackageFile;

export type MarketplacePluginListing = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "plugins";
  files: MarketplacePackageFile[];
  createdAt: string;
};

export type MarketplaceSkillListing = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  category: "skills";
  files: MarketplacePackageFile[];
  createdAt: string;
};

export type MarketplaceListing =
  | MarketplaceAgentListing
  | MarketplacePluginListing
  | MarketplaceSkillListing;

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

export type MarketplaceSkillInstallResult = {
  listingId: string;
  skill: {
    id: string;
    slug: string;
    label: string;
    agentId: string;
    paths: string[];
  };
};

export function isMarketplacePackageFile(value: unknown): value is MarketplacePackageFile {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.path === "string" && typeof row.content === "string" && row.path.length > 0;
}

/** @deprecated Prefer isMarketplacePackageFile. */
export const isMarketplacePluginFile = isMarketplacePackageFile;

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
  if (row.category === "plugins" || row.category === "skills") {
    return Array.isArray(row.files) && row.files.every(isMarketplacePackageFile);
  }
  return false;
}
