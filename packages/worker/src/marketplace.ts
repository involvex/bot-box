/** Marketplace: agent templates + OpenCode plugins/skills written into the runner workspace. */

import type {
  MarketplaceListing,
  MarketplacePackageFile,
  MarketplacePluginInstallResult,
  MarketplaceSkillInstallResult,
  MarketplaceInstallResult,
  MarketplaceSubmission,
  MarketplaceSubmitRequest,
} from "@botbox/protocol";
import {
  assertAgentId,
  assertWorkspaceRelative,
  isMarketplaceSubmitRequest,
} from "@botbox/protocol";

export type {
  MarketplaceListing,
  MarketplacePluginInstallResult,
  MarketplaceSkillInstallResult,
  MarketplaceInstallResult,
  MarketplaceSubmission,
  MarketplaceSubmitRequest,
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** In-memory fallback when D1 is unbound (unit tests). */
export const MEMORY_SUBMISSIONS: MarketplaceSubmission[] = [];
export const MEMORY_LISTINGS: MarketplaceListing[] = [];

export function resetMemoryMarketplace(): void {
  MEMORY_SUBMISSIONS.length = 0;
  MEMORY_LISTINGS.length = 0;
}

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

const WORKSPACE_NOTES_SKILL = `---
name: Workspace notes
description: Keep a short running notes file inside the agent workspace and prefer citations from it.
---

## Workflow

1. Read or create \`notes.md\` in the agent workspace.
2. Append short dated bullets; do not invent sources.
3. Prefer citing paths that already exist in the workspace.
`;

const QUEUE_CHECKLIST_SKILL = `---
name: Queue checklist
description: Draft shell-safe checklists and route risky steps through the Bot-Box approval queue.
---

## Workflow

1. List the steps as a checklist before running anything risky.
2. Never invent credentials or paste secret values into the prompt.
3. For shell, edits outside the workspace, or network calls, wait for an approval-queue decision.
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
  {
    id: "listing_skill_notes",
    slug: "workspace-notes",
    title: "Workspace notes",
    summary: "OpenCode skill that keeps a short notes file in the agent workspace.",
    category: "skills",
    files: [
      { path: "SKILL.md", content: WORKSPACE_NOTES_SKILL },
      {
        path: "references/policy.md",
        content: "# Notes policy\n\nKeep bullets short. Cite workspace paths only.\n",
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "listing_skill_queue",
    slug: "queue-checklist",
    title: "Queue checklist",
    summary: "OpenCode skill for drafting checklists and waiting on the approval queue.",
    category: "skills",
    files: [{ path: "SKILL.md", content: QUEUE_CHECKLIST_SKILL }],
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

function parseFilesJson(raw: unknown): MarketplacePackageFile[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is MarketplacePackageFile =>
          !!item &&
          typeof item === "object" &&
          typeof (item as MarketplacePackageFile).path === "string" &&
          typeof (item as MarketplacePackageFile).content === "string",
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
  if (category === "skills") {
    return {
      ...base,
      category: "skills",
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

export function findMemoryListing(idOrSlug: string): MarketplaceListing | undefined {
  return MEMORY_LISTINGS.find((item) => item.id === idOrSlug || item.slug === idOrSlug);
}

export function rememberListing(listing: MarketplaceListing): void {
  const index = MEMORY_LISTINGS.findIndex(
    (row) => row.id === listing.id || row.slug === listing.slug,
  );
  if (index >= 0) {
    MEMORY_LISTINGS[index] = listing;
  } else {
    MEMORY_LISTINGS.push(listing);
  }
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

/** Workspace-relative paths written under `.opencode/skills/<slug>/`. */
export function skillWorkspacePaths(
  listing: Extract<MarketplaceListing, { category: "skills" }>,
): string[] {
  return listing.files.map((file) => {
    const rel = assertWorkspaceRelative(file.path);
    return assertWorkspaceRelative(`.opencode/skills/${listing.slug}/${rel}`);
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

export function planSkillInstall(
  listing: MarketplaceListing,
  agentId: string,
): MarketplaceSkillInstallResult {
  if (listing.category !== "skills") {
    throw new Error("not a skill listing");
  }
  const id = assertAgentId(agentId);
  const paths = skillWorkspacePaths(listing);
  return {
    listingId: listing.id,
    skill: {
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
  files: MarketplacePackageFile[];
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

export function skillInstallForwardBody(
  listing: Extract<MarketplaceListing, { category: "skills" }>,
  agentId: string,
): {
  kind: "skill_install";
  agentId: string;
  slug: string;
  files: MarketplacePackageFile[];
} {
  const id = assertAgentId(agentId);
  for (const file of listing.files) {
    assertWorkspaceRelative(file.path);
  }
  return {
    kind: "skill_install",
    agentId: id,
    slug: listing.slug,
    files: listing.files,
  };
}

export function seedBindValues(listing: MarketplaceListing): unknown[] {
  if (listing.category === "plugins" || listing.category === "skills") {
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

export function assertMarketplaceSlug(slug: string): string {
  const value = slug.trim().toLowerCase();
  if (!SLUG.test(value)) {
    throw new Error("invalid_slug");
  }
  return value;
}

export function submissionFromRow(row: Record<string, unknown>): MarketplaceSubmission {
  const listing = listingFromRow(row);
  const statusRaw = String(row.status ?? "pending");
  const status =
    statusRaw === "approved" || statusRaw === "rejected" ? statusRaw : "pending";
  const reviewedAt = row.reviewedAt ?? row.reviewed_at;
  const meta = {
    status: status as MarketplaceSubmission["status"],
    ...(typeof reviewedAt === "string" && reviewedAt
      ? { reviewedAt: String(reviewedAt) }
      : {}),
  };
  if (listing.category === "plugins") {
    return { ...listing, ...meta };
  }
  if (listing.category === "skills") {
    return { ...listing, ...meta };
  }
  return { ...listing, ...meta };
}

export function submissionBindValues(submission: MarketplaceSubmission): unknown[] {
  if (submission.category === "plugins" || submission.category === "skills") {
    return [
      submission.id,
      submission.slug,
      submission.title,
      submission.summary,
      submission.category,
      "",
      "",
      JSON.stringify(submission.files),
      submission.status,
      submission.createdAt,
      submission.reviewedAt ?? null,
    ];
  }
  return [
    submission.id,
    submission.slug,
    submission.title,
    submission.summary,
    submission.category,
    submission.instructions,
    submission.defaultProviderProfileId,
    "[]",
    submission.status,
    submission.createdAt,
    submission.reviewedAt ?? null,
  ];
}

export function createSubmission(
  request: MarketplaceSubmitRequest,
  now = new Date().toISOString(),
): MarketplaceSubmission {
  if (!isMarketplaceSubmitRequest(request)) {
    throw new Error("invalid_submission");
  }
  const slug = assertMarketplaceSlug(request.slug);
  const id = `sub_${slug}_${now.replace(/[^0-9]/g, "").slice(0, 14)}`;
  const title = request.title.trim();
  const summary = request.summary.trim();
  if (!title || !summary) {
    throw new Error("invalid_submission");
  }
  if (request.category === "agents") {
    return {
      id,
      slug,
      title,
      summary,
      category: "agents",
      instructions: request.instructions,
      defaultProviderProfileId: request.defaultProviderProfileId,
      status: "pending",
      createdAt: now,
    };
  }
  if (request.files.length === 0) {
    throw new Error("files_required");
  }
  for (const file of request.files) {
    assertWorkspaceRelative(file.path);
  }
  if (request.category === "skills") {
    const hasSkillMd = request.files.some((file) => file.path === "SKILL.md");
    if (!hasSkillMd) {
      throw new Error("skill_md_required");
    }
  }
  return {
    id,
    slug,
    title,
    summary,
    category: request.category,
    files: request.files,
    status: "pending",
    createdAt: now,
  };
}

export function listingFromSubmission(submission: MarketplaceSubmission): MarketplaceListing {
  if (submission.category === "plugins") {
    return {
      id: `listing_${submission.slug}`,
      slug: submission.slug,
      title: submission.title,
      summary: submission.summary,
      category: "plugins",
      files: submission.files,
      createdAt: submission.createdAt,
    };
  }
  if (submission.category === "skills") {
    return {
      id: `listing_${submission.slug}`,
      slug: submission.slug,
      title: submission.title,
      summary: submission.summary,
      category: "skills",
      files: submission.files,
      createdAt: submission.createdAt,
    };
  }
  return {
    id: `listing_${submission.slug}`,
    slug: submission.slug,
    title: submission.title,
    summary: submission.summary,
    category: "agents",
    instructions: submission.instructions,
    defaultProviderProfileId: submission.defaultProviderProfileId,
    createdAt: submission.createdAt,
  };
}

export function approveSubmission(
  submission: MarketplaceSubmission,
  now = new Date().toISOString(),
): { submission: MarketplaceSubmission; listing: MarketplaceListing } {
  if (submission.status !== "pending") {
    throw new Error("not_pending");
  }
  return {
    submission: { ...submission, status: "approved", reviewedAt: now },
    listing: listingFromSubmission(submission),
  };
}

export function rejectSubmission(
  submission: MarketplaceSubmission,
  now = new Date().toISOString(),
): MarketplaceSubmission {
  if (submission.status !== "pending") {
    throw new Error("not_pending");
  }
  return { ...submission, status: "rejected", reviewedAt: now };
}

export function rememberSubmission(submission: MarketplaceSubmission): void {
  const index = MEMORY_SUBMISSIONS.findIndex((row) => row.id === submission.id);
  if (index >= 0) {
    MEMORY_SUBMISSIONS[index] = submission;
  } else {
    MEMORY_SUBMISSIONS.push(submission);
  }
}

export function findMemorySubmission(idOrSlug: string): MarketplaceSubmission | undefined {
  return MEMORY_SUBMISSIONS.find((row) => row.id === idOrSlug || row.slug === idOrSlug);
}

export function listMemorySubmissions(
  status?: MarketplaceSubmission["status"],
): MarketplaceSubmission[] {
  const rows = [...MEMORY_SUBMISSIONS].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!status) return rows;
  return rows.filter((row) => row.status === status);
}
