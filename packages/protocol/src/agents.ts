/** Agent row stored in D1 `agents` and returned by `/v1/agents`. */
export type Agent = {
  id: string;
  label: string;
  providerProfileId: string;
  workspacePath: string;
};

/** Create an agent. Secret names stay on the provider profile; this carries ids only. */
export type CreateAgentRequest = {
  label: string;
  providerProfileId: string;
  /** Defaults to `~/BotBox/Agents/{id}` when omitted or blank. */
  workspacePath?: string;
};

/** Partial update; omit fields that should stay unchanged. */
export type UpdateAgentRequest = {
  label?: string;
  providerProfileId?: string;
  workspacePath?: string;
};

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const LABEL_MAX = 80;
const WORKSPACE_MAX = 240;

export function isAgentId(value: unknown): value is string {
  return typeof value === "string" && AGENT_ID.test(value);
}

export function isAgentLabel(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().length <= LABEL_MAX;
}

/** Soft path check: non-empty, no null bytes, no `..` segments. Allows `~/…`. */
export function isAgentWorkspacePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const path = value.trim();
  if (!path || path.length > WORKSPACE_MAX || path.includes("\0")) return false;
  if (path.split(/[/\\]+/).some((part) => part === "..")) return false;
  return true;
}

export function isCreateAgentRequest(value: unknown): value is CreateAgentRequest {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  if (!isAgentLabel(row.label)) return false;
  if (typeof row.providerProfileId !== "string" || !row.providerProfileId.trim()) return false;
  if (row.workspacePath !== undefined && typeof row.workspacePath !== "string") return false;
  if (
    row.workspacePath !== undefined &&
    row.workspacePath.trim() !== "" &&
    !isAgentWorkspacePath(row.workspacePath)
  ) {
    return false;
  }
  return true;
}

export function isUpdateAgentRequest(value: unknown): value is UpdateAgentRequest {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  const hasLabel = row.label !== undefined;
  const hasProfile = row.providerProfileId !== undefined;
  const hasWorkspace = row.workspacePath !== undefined;
  if (!hasLabel && !hasProfile && !hasWorkspace) return false;
  if (hasLabel && !isAgentLabel(row.label)) return false;
  if (hasProfile && (typeof row.providerProfileId !== "string" || !row.providerProfileId.trim())) {
    return false;
  }
  if (hasWorkspace && !isAgentWorkspacePath(row.workspacePath)) return false;
  return true;
}
