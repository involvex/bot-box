/** Per-team SessionHub tunnels (one active runner per team; no WebRTC). */

export type Team = {
  id: string;
  label: string;
  /** Join token for the runner Bearer header. */
  joinToken: string;
  createdAt: string;
};

export type TeamRunnerStatus = {
  teamId: string;
  runnerId: string;
  status: "connected" | "disconnected";
};

export type CreateTeamRequest = {
  label: string;
  /** Optional id; otherwise derived from the label. */
  id?: string;
};

const TEAM_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function assertTeamId(id: string): string {
  const value = id.trim().toLowerCase();
  if (!TEAM_ID.test(value)) {
    throw new Error("invalid_team_id");
  }
  return value;
}

export function isTeam(value: unknown): value is Team {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.label === "string" &&
    typeof row.joinToken === "string" &&
    typeof row.createdAt === "string" &&
    TEAM_ID.test(row.id)
  );
}

function trimEdgeDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "-") start += 1;
  while (end > start && value[end - 1] === "-") end -= 1;
  return value.slice(start, end);
}

export function teamIdFromLabel(label: string): string {
  const slug = trimEdgeDashes(
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 48),
  );
  if (!slug) {
    throw new Error("invalid_team_id");
  }
  return assertTeamId(slug.startsWith("team-") || slug === "global" ? slug : `team-${slug}`);
}
