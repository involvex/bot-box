/** Marketplace agent templates (v0). Not streamed as BotBoxEvent. */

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

export function isMarketplaceListing(value: unknown): value is MarketplaceListing {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.slug === "string" &&
    typeof row.title === "string" &&
    typeof row.summary === "string" &&
    row.category === "agents" &&
    typeof row.instructions === "string" &&
    typeof row.defaultProviderProfileId === "string" &&
    typeof row.createdAt === "string"
  );
}
