import {
  assertAgentId,
  type Agent,
  type CreateAgentRequest,
  type UpdateAgentRequest,
} from "@botbox/protocol";

type AgentRow = {
  id: string;
  label: string;
  provider_profile_id: string;
  workspace_path: string;
  created_at: string;
};

const MEMORY_AGENTS: AgentRow[] = [];

export function resetMemoryAgents(): void {
  MEMORY_AGENTS.length = 0;
}

export function rememberAgent(agent: Agent, createdAt = new Date().toISOString()): Agent {
  const row: AgentRow = {
    id: agent.id,
    label: agent.label,
    provider_profile_id: agent.providerProfileId,
    workspace_path: agent.workspacePath,
    created_at: createdAt,
  };
  const index = MEMORY_AGENTS.findIndex((item) => item.id === agent.id);
  if (index >= 0) {
    MEMORY_AGENTS[index] = row;
  } else {
    MEMORY_AGENTS.push(row);
  }
  return agentFromRow(row);
}

export function forgetMemoryAgent(id: string): boolean {
  const index = MEMORY_AGENTS.findIndex((item) => item.id === id);
  if (index < 0) return false;
  MEMORY_AGENTS.splice(index, 1);
  return true;
}

export function listMemoryAgents(): Agent[] {
  return MEMORY_AGENTS.map(agentFromRow);
}

export function findMemoryAgent(id: string): Agent | null {
  const row = MEMORY_AGENTS.find((item) => item.id === id);
  return row ? agentFromRow(row) : null;
}

export function agentFromRow(row: {
  id: string;
  label: string;
  provider_profile_id?: string;
  providerProfileId?: string;
  workspace_path?: string;
  workspacePath?: string;
}): Agent {
  return {
    id: row.id,
    label: row.label,
    providerProfileId: row.providerProfileId ?? row.provider_profile_id ?? "",
    workspacePath: row.workspacePath ?? row.workspace_path ?? "",
  };
}

export function mintAgentId(existingIds: string[]): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const id = `agent_${suffix}`;
    if (!existingIds.includes(id)) {
      assertAgentId(id);
      return id;
    }
  }
  const fallback = `agent_${Date.now().toString(36)}`;
  assertAgentId(fallback);
  return fallback;
}

export function defaultWorkspacePath(id: string): string {
  return `~/BotBox/Agents/${id}`;
}

export function buildCreatedAgent(
  body: CreateAgentRequest,
  existingIds: string[],
): Agent {
  const id = mintAgentId(existingIds);
  const label = body.label.trim();
  const providerProfileId = body.providerProfileId.trim();
  const workspacePath =
    body.workspacePath?.trim() || defaultWorkspacePath(id);
  return { id, label, providerProfileId, workspacePath };
}

export function applyAgentUpdate(current: Agent, body: UpdateAgentRequest): Agent {
  return {
    id: current.id,
    label: body.label !== undefined ? body.label.trim() : current.label,
    providerProfileId:
      body.providerProfileId !== undefined
        ? body.providerProfileId.trim()
        : current.providerProfileId,
    workspacePath:
      body.workspacePath !== undefined
        ? body.workspacePath.trim()
        : current.workspacePath,
  };
}
