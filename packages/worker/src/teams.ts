/** Team tunnels: D1 teams + join tokens for per-team SessionHub runners. */

import { assertTeamId, teamIdFromLabel, type CreateTeamRequest, type Team } from "@botbox/protocol";

export type { Team, CreateTeamRequest };

/** In-memory fallback when D1 is unbound (unit tests). */
export const MEMORY_TEAMS: Team[] = [
  {
    id: "global",
    label: "Global",
    joinToken: "",
    createdAt: "2026-01-01T00:00:00.000Z",
  },
];

export function resetMemoryTeams(): void {
  MEMORY_TEAMS.length = 0;
  MEMORY_TEAMS.push({
    id: "global",
    label: "Global",
    joinToken: "",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
}

export function teamFromRow(row: Record<string, unknown>): Team {
  return {
    id: String(row.id ?? ""),
    label: String(row.label ?? ""),
    joinToken: String(row.joinToken ?? row.join_token ?? ""),
    createdAt: String(row.createdAt ?? row.created_at ?? ""),
  };
}

export function mintJoinToken(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export function createTeam(request: CreateTeamRequest, now = new Date().toISOString()): Team {
  const label = request.label.trim();
  if (!label) {
    throw new Error("label_required");
  }
  const id = request.id?.trim() ? assertTeamId(request.id) : teamIdFromLabel(label);
  return {
    id,
    label,
    joinToken: mintJoinToken(),
    createdAt: now,
  };
}

export function rotateTeamToken(team: Team, now = new Date().toISOString()): Team {
  return {
    ...team,
    joinToken: mintJoinToken(),
    createdAt: team.createdAt,
    // keep createdAt; rotation does not change created_at in D1, only token
  };
}

export function rememberTeam(team: Team): void {
  const index = MEMORY_TEAMS.findIndex((row) => row.id === team.id);
  if (index >= 0) {
    MEMORY_TEAMS[index] = team;
  } else {
    MEMORY_TEAMS.push(team);
  }
}

export function findMemoryTeam(id: string): Team | undefined {
  return MEMORY_TEAMS.find((row) => row.id === id);
}

export function forgetMemoryTeam(id: string): boolean {
  if (id === "global") return false;
  const index = MEMORY_TEAMS.findIndex((row) => row.id === id);
  if (index < 0) return false;
  MEMORY_TEAMS.splice(index, 1);
  return true;
}

export function listMemoryTeams(): Team[] {
  return [...MEMORY_TEAMS].sort((a, b) => a.label.localeCompare(b.label));
}

export function resolveTeamId(value: unknown): string {
  if (typeof value === "string" && value.trim()) {
    return assertTeamId(value);
  }
  return "global";
}

/** Exact match. Empty expected is only valid for the local `global` team. */
export function joinTokenMatches(expected: string, provided: string | undefined): boolean {
  const got = (provided ?? "").trim();
  const want = expected.trim();
  if (!want) {
    return got.length === 0;
  }
  return got === want;
}

/** Non-`global` teams must present a non-empty exact join token. */
export function joinTokenAllowedForTeam(
  teamId: string,
  expected: string,
  provided: string | undefined,
): boolean {
  if (teamId !== "global" && !expected.trim()) {
    return false;
  }
  return joinTokenMatches(expected, provided);
}
