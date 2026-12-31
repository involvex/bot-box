import {
  assertAgentId,
  assertTeamId,
  assertWorkspaceRelative,
  getPreset,
  isAllowedCloudBaseUrl,
  isCloudProviderSecretName,
  isCreateAgentRequest,
  isCreateProviderProfileRequest,
  isMarketplaceSubmitRequest,
  isProviderPresetId,
  isUpdateAgentRequest,
  type Agent,
  type AgentMsgEvent,
  type BotBoxEvent,
  type ChatStreamRequest,
  type CreateProviderProfileRequest,
  type ProviderDriver,
  type ProviderPresetId,
  type ProviderProfile,
  type QueueStatusEvent,
} from "@botbox/protocol";
import {
  agentFromRow,
  applyAgentUpdate,
  buildCreatedAgent,
  findMemoryAgent,
  forgetMemoryAgent,
  listMemoryAgents,
  rememberAgent,
} from "./agents.ts";
import {
  appendChatTurnUnlessDuplicate,
  CHAT_TURN_LIMIT_DEFAULT,
  deleteChatSession,
  latestUserContent,
  listChatSessions,
  loadChatTurns,
} from "./chat-turns.ts";
import { formatSse } from "./event-log.ts";
import {
  filePutChunkFrames,
  persistFileMeta,
  planFileUpload,
  type FileUploadInput,
} from "./files.ts";
import {
  MEMORY_LISTINGS,
  SEED_LISTINGS,
  approveSubmission,
  createSubmission,
  findMemoryListing,
  findMemorySubmission,
  findSeedListing,
  installFromListing,
  listMemorySubmissions,
  listingFromRow,
  planPluginInstall,
  planSkillInstall,
  pluginInstallForwardBody,
  rejectSubmission,
  rememberListing,
  rememberSubmission,
  seedBindValues,
  skillInstallForwardBody,
  submissionBindValues,
  submissionFromRow,
  type MarketplaceListing,
  type MarketplaceSubmission,
} from "./marketplace.ts";
import { streamOpenAiCompatible } from "./openai-compat.ts";
import { completePairing, persistPairing, resetMemoryPairing } from "./pairing.ts";
import {
  clampQueueLimit,
  isQueueStatus,
  listQueueTasks,
  persistQueueStatus,
  resetMemoryTasks,
  updateQueueTaskStatus,
} from "./queues.ts";
import { applyCors } from "./cors.ts";
import { listSecretStatus, overlaySecret, putSecret, resetSecretOverlay } from "./secrets.ts";
import { SessionHub, type Env } from "./session-hub.ts";
import {
  createTeam,
  findMemoryTeam,
  forgetMemoryTeam,
  joinTokenAllowedForTeam,
  listMemoryTeams,
  rememberTeam,
  resolveTeamId,
  rotateTeamToken,
  teamFromRow,
  type Team,
} from "./teams.ts";

export { SessionHub };
export type { Env };
export { resetMemoryPairing, resetMemoryTasks, resetSecretOverlay };

function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function hubStub(env: Env, hubName: string) {
  const id = env.SESSION_HUB.idFromName(hubName);
  return env.SESSION_HUB.get(id);
}

function bearerToken(request: Request): string {
  return (
    request.headers
      .get("authorization")
      ?.replace(/^Bearer\s+/i, "")
      .trim() ?? ""
  );
}

async function listTeams(env: Env): Promise<Team[]> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT id, label, join_token as joinToken, created_at as createdAt
       FROM teams ORDER BY label`,
    ).all();
    if (results && results.length > 0) {
      return results.map((row) => teamFromRow(row as Record<string, unknown>));
    }
  } catch {
    /* D1 unbound */
  }
  return listMemoryTeams();
}

async function getTeam(env: Env, id: string): Promise<Team | null> {
  const teamId = assertTeamId(id);
  try {
    const row = await env.DB.prepare(
      `SELECT id, label, join_token as joinToken, created_at as createdAt
       FROM teams WHERE id = ?`,
    )
      .bind(teamId)
      .first();
    if (row) return teamFromRow(row as Record<string, unknown>);
  } catch {
    /* fall through */
  }
  return findMemoryTeam(teamId) ?? null;
}

async function persistTeam(env: Env, team: Team): Promise<void> {
  rememberTeam(team);
  try {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO teams (id, label, join_token, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind(team.id, team.label, team.joinToken, team.createdAt)
      .run();
  } catch {
    /* ok without D1 */
  }
}

async function deleteTeam(env: Env, id: string): Promise<boolean> {
  const teamId = assertTeamId(id);
  if (teamId === "global") return false;
  let existed = false;
  try {
    const row = await env.DB.prepare(`SELECT id FROM teams WHERE id = ?`)
      .bind(teamId)
      .first<{ id: string }>();
    if (row) {
      existed = true;
      await env.DB.prepare(`DELETE FROM teams WHERE id = ?`).bind(teamId).run();
    }
  } catch {
    /* D1 unbound */
  }
  if (forgetMemoryTeam(teamId)) existed = true;
  return existed;
}

async function closeTeamRunner(env: Env, teamId: string, reason: string): Promise<void> {
  try {
    await hubStub(env, teamId).fetch(
      `https://hub/runner/disconnect?reason=${encodeURIComponent(reason)}`,
      { method: "POST" },
    );
  } catch {
    /* hub optional in unit tests */
  }
}

async function verifyRunnerJoin(env: Env, teamId: string, token: string): Promise<boolean> {
  const team = await getTeam(env, teamId);
  if (!team) return false;
  if (joinTokenAllowedForTeam(teamId, team.joinToken, token)) return true;
  // Legacy global env token still accepted for the default team.
  if (teamId === "global" && env.RUNNER_TOKEN && token === env.RUNNER_TOKEN) {
    return true;
  }
  return false;
}

function requireOperator(env: Env, request: Request): Response | null {
  const expected = (env.BOTBOX_OPERATOR_TOKEN ?? "").trim();
  const got = bearerToken(request);
  if (!expected || got !== expected) {
    return json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}

async function resolveSecret(env: Env, secretName: string): Promise<string | undefined> {
  if (!isCloudProviderSecretName(secretName)) return undefined;
  const overlay = await overlaySecret(env, secretName);
  if (overlay) return overlay;
  switch (secretName) {
    case "OPENAI_API_KEY":
      return env.OPENAI_API_KEY;
    case "KILO_API_KEY":
      return env.KILO_API_KEY;
    case "GEMINI_API_KEY":
      return env.GEMINI_API_KEY;
    case "XAI_API_KEY":
      return env.XAI_API_KEY;
    case "CUSTOM_API_KEY":
      return env.CUSTOM_API_KEY;
    default: {
      const _exhaustive: never = secretName;
      return _exhaustive;
    }
  }
}

const SEEDED_PRESET_IDS = [
  "openai",
  "kilo",
  "gemini",
  "xai",
  "opencode-local",
  "cli-local",
  "acp-local",
] as const;

function builtinProfile(id: string): ProviderProfile | null {
  if (!id.startsWith("profile_")) return null;
  const presetId = id.slice("profile_".length);
  if (!isProviderPresetId(presetId) || presetId === "custom") return null;
  if (!(SEEDED_PRESET_IDS as readonly string[]).includes(presetId)) return null;
  const preset = getPreset(presetId);
  return {
    id,
    presetId: preset.id,
    label: preset.label,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    secretName: preset.secretName,
    route: preset.preferredRoute,
  };
}

function builtinProfiles(): ProviderProfile[] {
  return SEEDED_PRESET_IDS.map((presetId) => builtinProfile(`profile_${presetId}`)!);
}

async function resolveProfile(env: Env, id: string | undefined): Promise<ProviderProfile | null> {
  const requested = (id ?? "").trim() || "profile_openai";
  try {
    const row = await loadProfile(env, requested);
    if (row) return row;
  } catch {
    /* D1 unbound or unmigrated */
  }
  return builtinProfile(requested);
}

async function loadProfile(env: Env, id: string): Promise<ProviderProfile | null> {
  const row = await env.DB.prepare(
    `SELECT id, preset_id as presetId, label, base_url as baseUrl, model, secret_name as secretName, route
     FROM provider_profiles WHERE id = ?`,
  )
    .bind(id)
    .first<{
      id: string;
      presetId: ProviderProfile["presetId"];
      label: string;
      baseUrl: string;
      model: string;
      secretName: string;
      route: ProviderProfile["route"];
    }>();
  return row ?? null;
}

function driverFor(presetId: string): ProviderDriver {
  switch (presetId) {
    case "openai":
    case "kilo":
    case "gemini":
    case "xai":
    case "opencode-local":
    case "cli-local":
    case "acp-local":
    case "custom":
      return getPreset(presetId).driver;
    default:
      return "openai-compatible";
  }
}

function defaultProfile(): ProviderProfile {
  const preset = getPreset("openai");
  return {
    id: "default_openai",
    presetId: preset.id,
    label: preset.label,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    secretName: preset.secretName,
    route: preset.preferredRoute,
  };
}

async function ensureProviderProfile(
  env: Env,
  presetId: "openai" | "kilo" | "gemini" | "xai" | "opencode-local" | "cli-local" | "acp-local",
  now: string,
) {
  const preset = getPreset(presetId);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO provider_profiles (id, preset_id, label, base_url, model, secret_name, route, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      `profile_${preset.id}`,
      preset.id,
      preset.label,
      preset.baseUrl,
      preset.defaultModel,
      preset.secretName,
      preset.preferredRoute,
      now,
    )
    .run();
}

function profileIdForCreate(presetId: ProviderPresetId): string {
  if (presetId === "custom") return "profile_custom";
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return `profile_${presetId}_${suffix}`;
}

async function upsertProviderProfile(
  env: Env,
  body: CreateProviderProfileRequest,
): Promise<ProviderProfile> {
  const preset = getPreset(body.presetId);
  const baseUrl = (body.baseUrl?.trim() || preset.baseUrl).trim();
  const model = (body.model?.trim() || preset.defaultModel).trim();
  const secretName = (body.secretName?.trim() || preset.secretName).trim();
  const label = (body.label?.trim() || preset.label).trim() || preset.label;

  if (preset.id === "custom") {
    if (!baseUrl || !model || !secretName) {
      throw new Error("custom profile requires baseUrl, model, and secretName");
    }
  }

  const now = new Date().toISOString();
  const id = profileIdForCreate(preset.id);
  const profile: ProviderProfile = {
    id,
    presetId: preset.id,
    label,
    baseUrl,
    model,
    secretName,
    route: preset.preferredRoute,
  };

  await env.DB.prepare(
    `INSERT OR REPLACE INTO provider_profiles
     (id, preset_id, label, base_url, model, secret_name, route, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      profile.id,
      profile.presetId,
      profile.label,
      profile.baseUrl,
      profile.model,
      profile.secretName,
      profile.route,
      now,
    )
    .run();

  return profile;
}

async function ensureSeed(env: Env) {
  const now = new Date().toISOString();
  const count = await env.DB.prepare(`SELECT COUNT(*) as c FROM provider_profiles`).first<{
    c: number;
  }>();
  if ((count?.c ?? 0) === 0) {
    for (const presetId of SEEDED_PRESET_IDS) {
      await ensureProviderProfile(env, presetId, now);
    }
    await env.DB.prepare(
      `INSERT OR IGNORE INTO agents (id, label, provider_profile_id, workspace_path, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind("agent_1", "Primary", "profile_openai", "~/BotBox/Agents/agent_1", now)
      .run();

    for (const listing of SEED_LISTINGS) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO marketplace_listings
         (id, slug, title, summary, category, instructions, default_provider_profile_id, files_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(...seedBindValues(listing))
        .run();
    }

    await env.DB.prepare(
      `INSERT OR IGNORE INTO teams (id, label, join_token, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind("global", "Global", env.RUNNER_TOKEN ?? "", "2026-01-01T00:00:00.000Z")
      .run();
  }

  // Existing DBs still gain missing preset profiles without a wipe.
  for (const presetId of SEEDED_PRESET_IDS) {
    await ensureProviderProfile(env, presetId, now);
  }
}

async function listMarketplace(env: Env): Promise<MarketplaceListing[]> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT id, slug, title, summary, category, instructions,
              default_provider_profile_id as defaultProviderProfileId,
              files_json as filesJson, created_at as createdAt
       FROM marketplace_listings ORDER BY title`,
    ).all();
    if (results && results.length > 0) {
      return results.map((row) => listingFromRow(row as Record<string, unknown>));
    }
  } catch {
    /* D1 unbound or migration pending */
  }
  return [...SEED_LISTINGS, ...MEMORY_LISTINGS];
}

async function getMarketplaceListing(
  env: Env,
  idOrSlug: string,
): Promise<MarketplaceListing | null> {
  try {
    const row = await env.DB.prepare(
      `SELECT id, slug, title, summary, category, instructions,
              default_provider_profile_id as defaultProviderProfileId,
              files_json as filesJson, created_at as createdAt
       FROM marketplace_listings WHERE id = ? OR slug = ?`,
    )
      .bind(idOrSlug, idOrSlug)
      .first();
    if (row) return listingFromRow(row as Record<string, unknown>);
  } catch {
    /* fall through to seed */
  }
  return findSeedListing(idOrSlug) ?? findMemoryListing(idOrSlug) ?? null;
}

async function listSubmissions(
  env: Env,
  status?: MarketplaceSubmission["status"],
): Promise<MarketplaceSubmission[]> {
  try {
    const query = status
      ? `SELECT id, slug, title, summary, category, instructions,
                default_provider_profile_id as defaultProviderProfileId,
                files_json as filesJson, status, created_at as createdAt,
                reviewed_at as reviewedAt
         FROM marketplace_submissions WHERE status = ? ORDER BY created_at`
      : `SELECT id, slug, title, summary, category, instructions,
                default_provider_profile_id as defaultProviderProfileId,
                files_json as filesJson, status, created_at as createdAt,
                reviewed_at as reviewedAt
         FROM marketplace_submissions ORDER BY created_at`;
    const stmt = status ? env.DB.prepare(query).bind(status) : env.DB.prepare(query);
    const { results } = await stmt.all();
    if (results) {
      return results.map((row) => submissionFromRow(row as Record<string, unknown>));
    }
  } catch {
    /* D1 unbound */
  }
  return listMemorySubmissions(status);
}

async function getSubmission(env: Env, idOrSlug: string): Promise<MarketplaceSubmission | null> {
  try {
    const row = await env.DB.prepare(
      `SELECT id, slug, title, summary, category, instructions,
              default_provider_profile_id as defaultProviderProfileId,
              files_json as filesJson, status, created_at as createdAt,
              reviewed_at as reviewedAt
       FROM marketplace_submissions WHERE id = ? OR slug = ?`,
    )
      .bind(idOrSlug, idOrSlug)
      .first();
    if (row) return submissionFromRow(row as Record<string, unknown>);
  } catch {
    /* fall through */
  }
  return findMemorySubmission(idOrSlug) ?? null;
}

async function persistSubmission(env: Env, submission: MarketplaceSubmission): Promise<void> {
  rememberSubmission(submission);
  try {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO marketplace_submissions
       (id, slug, title, summary, category, instructions, default_provider_profile_id,
        files_json, status, created_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(...submissionBindValues(submission))
      .run();
  } catch {
    /* ok without D1 */
  }
}

async function persistApprovedListing(env: Env, listing: MarketplaceListing): Promise<void> {
  rememberListing(listing);
  try {
    await env.DB.prepare(
      `INSERT OR REPLACE INTO marketplace_listings
       (id, slug, title, summary, category, instructions, default_provider_profile_id, files_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(...seedBindValues(listing))
      .run();
  } catch {
    /* ok without D1 */
  }
}

async function routeRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/v1/health") {
    return json({ ok: true, env: env.BOTBOX_ENV ?? "dev" });
  }

  try {
    await ensureSeed(env);
  } catch {
    /* D1 may be unbound in unit tests */
  }

  if (path === "/v1/providers" && request.method === "GET") {
    try {
      const { results } = await env.DB.prepare(
        `SELECT id, preset_id as presetId, label, base_url as baseUrl, model, secret_name as secretName, route
           FROM provider_profiles ORDER BY label`,
      ).all();
      if (results && results.length > 0) {
        return json({ items: results });
      }
    } catch {
      /* D1 unbound or unmigrated */
    }
    return json({ items: builtinProfiles() });
  }

  if (path === "/v1/secrets" && request.method === "GET") {
    return json({ items: await listSecretStatus(env) });
  }

  if (path === "/v1/secrets" && request.method === "PUT") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, { status: 400 });
    }
    if (!body || typeof body !== "object") {
      return json({ error: "invalid_secret" }, { status: 400 });
    }
    const record = body as { name?: unknown; value?: unknown };
    const saved = await putSecret(env, record.name, record.value);
    if ("error" in saved) {
      return json({ error: saved.error }, { status: 400 });
    }
    return json(saved);
  }

  if (path === "/v1/providers" && request.method === "POST") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "invalid_json" }, { status: 400 });
    }
    if (!isCreateProviderProfileRequest(body)) {
      return json({ error: "invalid_provider_profile" }, { status: 400 });
    }
    try {
      const profile = await upsertProviderProfile(env, body);
      return json(profile, { status: 201 });
    } catch (err) {
      return json(
        {
          error: "provider_profile_failed",
          message: err instanceof Error ? err.message : "failed to save profile",
        },
        { status: 500 },
      );
    }
  }

  if (path === "/v1/agents" && request.method === "GET") {
    try {
      const { results } = await env.DB.prepare(
        `SELECT id, label, provider_profile_id as providerProfileId, workspace_path as workspacePath
           FROM agents ORDER BY created_at`,
      ).all<{
        id: string;
        label: string;
        providerProfileId: string;
        workspacePath: string;
      }>();
      const items = (results ?? []).map((row) => agentFromRow(row));
      if (items.length > 0) return json({ items });
    } catch {
      /* fall through to memory / seed */
    }
    const memory = listMemoryAgents();
    if (memory.length > 0) return json({ items: memory });
    return json({
      items: [
        {
          id: "agent_1",
          label: "Primary",
          providerProfileId: "profile_openai",
          workspacePath: "~/BotBox/Agents/agent_1",
        },
      ],
    });
  }

  if (path === "/v1/agents" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!isCreateAgentRequest(body)) {
      return json({ error: "invalid_agent" }, { status: 400 });
    }
    const profile = await loadProfile(env, body.providerProfileId.trim());
    if (!profile) {
      return json({ error: "unknown_provider_profile" }, { status: 400 });
    }
    let existingIds: string[] = [];
    try {
      const { results } = await env.DB.prepare(`SELECT id FROM agents`).all<{ id: string }>();
      existingIds = (results ?? []).map((row) => row.id);
    } catch {
      existingIds = listMemoryAgents().map((row) => row.id);
    }
    const agent = buildCreatedAgent(body, existingIds);
    const now = new Date().toISOString();
    try {
      await env.DB.prepare(
        `INSERT INTO agents (id, label, provider_profile_id, workspace_path, created_at)
           VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(agent.id, agent.label, agent.providerProfileId, agent.workspacePath, now)
        .run();
    } catch {
      rememberAgent(agent, now);
    }
    return json(agent, { status: 201 });
  }

  const agentMatch = path.match(/^\/v1\/agents\/([^/]+)$/);
  if (agentMatch && request.method === "PATCH") {
    let agentId: string;
    try {
      agentId = assertAgentId(decodeURIComponent(agentMatch[1]!));
    } catch {
      return json({ error: "invalid_agent_id" }, { status: 400 });
    }
    const body = await request.json().catch(() => null);
    if (!isUpdateAgentRequest(body)) {
      return json({ error: "invalid_agent" }, { status: 400 });
    }
    if (body.providerProfileId !== undefined) {
      const profile = await loadProfile(env, body.providerProfileId.trim());
      if (!profile) {
        return json({ error: "unknown_provider_profile" }, { status: 400 });
      }
    }
    let current: Agent | null = null;
    try {
      const row = await env.DB.prepare(
        `SELECT id, label, provider_profile_id as providerProfileId, workspace_path as workspacePath
           FROM agents WHERE id = ?`,
      )
        .bind(agentId)
        .first<{
          id: string;
          label: string;
          providerProfileId: string;
          workspacePath: string;
        }>();
      if (row) current = agentFromRow(row);
    } catch {
      current = findMemoryAgent(agentId);
    }
    if (!current) {
      current = findMemoryAgent(agentId);
    }
    if (!current) return json({ error: "not_found" }, { status: 404 });
    const updated = applyAgentUpdate(current, body);
    try {
      await env.DB.prepare(
        `UPDATE agents SET label = ?, provider_profile_id = ?, workspace_path = ? WHERE id = ?`,
      )
        .bind(updated.label, updated.providerProfileId, updated.workspacePath, updated.id)
        .run();
    } catch {
      rememberAgent(updated);
    }
    return json(updated);
  }

  if (agentMatch && request.method === "DELETE") {
    let agentId: string;
    try {
      agentId = assertAgentId(decodeURIComponent(agentMatch[1]!));
    } catch {
      return json({ error: "invalid_agent_id" }, { status: 400 });
    }
    let existed = false;
    try {
      const row = await env.DB.prepare(`SELECT id FROM agents WHERE id = ?`)
        .bind(agentId)
        .first<{ id: string }>();
      if (row) {
        existed = true;
        await env.DB.prepare(`DELETE FROM agent_plugins WHERE agent_id = ?`).bind(agentId).run();
        await env.DB.prepare(`DELETE FROM agent_skills WHERE agent_id = ?`).bind(agentId).run();
        await env.DB.prepare(`DELETE FROM workspaces WHERE agent_id = ?`).bind(agentId).run();
        await env.DB.prepare(`DELETE FROM agents WHERE id = ?`).bind(agentId).run();
      }
    } catch {
      existed = forgetMemoryAgent(agentId);
    }
    if (!existed) {
      existed = forgetMemoryAgent(agentId);
    }
    if (!existed) return json({ error: "not_found" }, { status: 404 });
    return json({ ok: true, id: agentId });
  }

  if (path === "/v1/teams" && request.method === "GET") {
    return json({ items: await listTeams(env) });
  }

  if (path === "/v1/teams" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { label?: string; id?: string };
    let team: Team;
    try {
      team = createTeam({ label: body.label ?? "", id: body.id });
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "invalid_team" }, { status: 400 });
    }
    if (await getTeam(env, team.id)) {
      return json({ error: "team_exists" }, { status: 409 });
    }
    await persistTeam(env, team);
    return json(team, { status: 201 });
  }

  const teamMatch = path.match(/^\/v1\/teams\/([^/]+)$/);
  if (teamMatch && request.method === "GET") {
    const team = await getTeam(env, decodeURIComponent(teamMatch[1]!));
    if (!team) return json({ error: "not_found" }, { status: 404 });
    let runnerStatus: "connected" | "disconnected" = "disconnected";
    let runnerId = "runner_default";
    try {
      const statusRes = await hubStub(env, team.id).fetch("https://hub/runner/status");
      if (statusRes.ok) {
        const statusBody = (await statusRes.json()) as {
          status?: string;
          runnerId?: string;
        };
        if (statusBody.status === "connected") runnerStatus = "connected";
        if (statusBody.runnerId) runnerId = statusBody.runnerId;
      }
    } catch {
      /* hub optional */
    }
    return json({ ...team, runnerId, runnerStatus });
  }

  if (teamMatch && request.method === "DELETE") {
    let teamId: string;
    try {
      teamId = assertTeamId(decodeURIComponent(teamMatch[1]!));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    if (teamId === "global") {
      return json({ error: "cannot_delete_global" }, { status: 400 });
    }
    const existed = await deleteTeam(env, teamId);
    if (!existed) return json({ error: "not_found" }, { status: 404 });
    await closeTeamRunner(env, teamId, "team_deleted");
    return json({ ok: true, id: teamId });
  }

  const rotateMatch = path.match(/^\/v1\/teams\/([^/]+)\/rotate-token$/);
  if (rotateMatch && request.method === "POST") {
    const team = await getTeam(env, decodeURIComponent(rotateMatch[1]!));
    if (!team) return json({ error: "not_found" }, { status: 404 });
    const rotated = rotateTeamToken(team);
    await persistTeam(env, rotated);
    await closeTeamRunner(env, team.id, "token_rotated");
    return json(rotated);
  }

  if (path === "/v1/pair" && request.method === "POST") {
    const code = crypto.randomUUID().slice(0, 8).toUpperCase();
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const createdAt = new Date().toISOString();
    await persistPairing(env.DB, {
      code,
      deviceId: null,
      token: null,
      expiresAt,
      createdAt,
    });
    return json({ code, expiresAt });
  }

  if (path === "/v1/pair/complete" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { code?: string };
    const result = await completePairing(env.DB, body.code);
    if (!result.ok) return json({ error: result.error }, { status: result.status });
    return json({ deviceId: result.deviceId, token: result.token });
  }

  if (path === "/v1/queues" && request.method === "GET") {
    let teamId: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId"));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const statusRaw = url.searchParams.get("status")?.trim() ?? "";
    if (statusRaw && !isQueueStatus(statusRaw)) {
      return json({ error: "invalid_status" }, { status: 400 });
    }
    const items = await listQueueTasks(env.DB, {
      teamId,
      status: statusRaw || undefined,
      limit: clampQueueLimit(url.searchParams.get("limit")),
    });
    return json({ items });
  }

  if (path === "/v1/queues" && request.method === "POST") {
    const body = (await request.json()) as {
      agentId?: string;
      detail?: string;
      teamId?: string;
    };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const event: QueueStatusEvent = {
      type: "queue_status",
      taskId,
      agentId: body.agentId ?? "agent_1",
      status: "pending",
      detail: body.detail ?? "awaiting approval",
    };
    await persistQueueStatus(env.DB, event, teamId, now);
    const stub = hubStub(env, teamId);
    await stub.fetch("https://hub/broadcast", {
      method: "POST",
      body: JSON.stringify(event),
    });
    return json(event, { status: 201 });
  }

  const queueAction = path.match(/^\/v1\/queues\/([^/]+)\/(approve|reject)$/);
  if (queueAction && request.method === "POST") {
    const taskId = decodeURIComponent(queueAction[1]!);
    const action = queueAction[2]!;
    if (!taskId) return json({ error: "task_required" }, { status: 400 });
    const body = (await request.json().catch(() => ({}))) as { teamId?: string };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const kind = action === "approve" ? "queue_approve" : "queue_reject";
    try {
      const forward = await hubStub(env, teamId).fetch("https://hub/runner/forward", {
        method: "POST",
        body: JSON.stringify({ kind, taskId }),
      });
      if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
    const status = action === "approve" ? "approved" : "rejected";
    await updateQueueTaskStatus(env.DB, taskId, status);
    return json({ ok: true, taskId, status }, { status: 202 });
  }

  if (path === "/v1/messages" && request.method === "POST") {
    const body = (await request.json()) as {
      fromAgentId?: string;
      toAgentId?: string;
      body?: string;
      teamId?: string;
    };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const messageId = `msg_${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const event: BotBoxEvent = {
      type: "agent_msg",
      fromAgentId: body.fromAgentId ?? "agent_1",
      toAgentId: body.toAgentId ?? "agent_2",
      messageId,
      body: body.body ?? "",
      createdAt,
    };
    try {
      await env.DB.prepare(
        `INSERT INTO messages (id, from_agent_id, to_agent_id, body, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(messageId, event.fromAgentId, event.toAgentId, event.body, createdAt)
        .run();
    } catch {
      /* ok */
    }
    const stub = hubStub(env, teamId);
    await stub.fetch("https://hub/broadcast", {
      method: "POST",
      body: JSON.stringify(event),
    });
    return json(event, { status: 201 });
  }

  if (path === "/v1/messages" && request.method === "GET") {
    let teamId: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId"));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    // The messages table has no team_id column; team scopes the hub broadcast
    // on POST, not this D1 list. Keep the param validated for symmetry.
    void teamId;
    const agentId = url.searchParams.get("agentId")?.trim() ?? "";
    const limitRaw = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.floor(limitRaw))) : 50;
    let messages: AgentMsgEvent[] = [];
    try {
      const stmt = agentId
        ? env.DB.prepare(
            `SELECT id, from_agent_id, to_agent_id, body, created_at
               FROM messages
               WHERE from_agent_id = ? OR to_agent_id = ?
               ORDER BY created_at DESC LIMIT ?`,
          ).bind(agentId, agentId, limit)
        : env.DB.prepare(
            `SELECT id, from_agent_id, to_agent_id, body, created_at
               FROM messages ORDER BY created_at DESC LIMIT ?`,
          ).bind(limit);
      const { results } = await stmt.all<{
        id: string;
        from_agent_id: string;
        to_agent_id: string;
        body: string;
        created_at: string;
      }>();
      messages = (results ?? []).map((row) => ({
        type: "agent_msg" as const,
        fromAgentId: row.from_agent_id,
        toAgentId: row.to_agent_id,
        messageId: row.id,
        body: row.body,
        createdAt: row.created_at,
      }));
    } catch {
      /* D1 unbound in unit tests */
    }
    return json({ messages });
  }

  if (path === "/v1/files/pull" && request.method === "POST") {
    const body = (await request.json()) as {
      agentId?: string;
      name?: string;
      teamId?: string;
    };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
      assertAgentId(body.agentId ?? "");
      assertWorkspaceRelative(body.name ?? "");
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid file name" },
        { status: 400 },
      );
    }
    try {
      const forward = await hubStub(env, teamId).fetch("https://hub/runner/forward", {
        method: "POST",
        body: JSON.stringify({ kind: "file_get", agentId: body.agentId, name: body.name }),
      });
      if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
    return json({ ok: true }, { status: 202 });
  }

  if (path === "/v1/workspace/files" && request.method === "GET") {
    let teamId: string;
    let agentId: string;
    let prefix = "";
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId") ?? url.searchParams.get("team"));
      agentId = assertAgentId(url.searchParams.get("agentId") ?? "");
      prefix = (url.searchParams.get("prefix") ?? "").trim();
      if (prefix) assertWorkspaceRelative(prefix);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_request" },
        { status: 400 },
      );
    }
    try {
      const rpc = await hubStub(env, teamId).fetch("https://hub/runner/rpc", {
        method: "POST",
        body: JSON.stringify({ kind: "file_list", agentId, prefix }),
      });
      const body = (await rpc.json()) as {
        ok?: boolean;
        items?: unknown;
        error?: string;
      };
      if (!rpc.ok) {
        return json({ error: body.error ?? "runner_unavailable" }, { status: rpc.status });
      }
      if (body.ok === false) {
        return json({ error: body.error ?? "file rejected" }, { status: 400 });
      }
      return json({ items: body.items ?? [], agentId, prefix, teamId });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/workspace/files" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      agentId?: string;
      name?: string;
      text?: string;
      dataBase64?: string;
      teamId?: string;
    };
    let teamId: string;
    let agentId: string;
    let name: string;
    try {
      teamId = resolveTeamId(body.teamId);
      agentId = assertAgentId(body.agentId ?? "");
      name = assertWorkspaceRelative(body.name ?? "");
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_request" },
        { status: 400 },
      );
    }
    const hasText = typeof body.text === "string";
    const hasB64 = typeof body.dataBase64 === "string";
    if (hasText === hasB64) {
      return json({ error: "provide text or dataBase64" }, { status: 400 });
    }
    try {
      const rpc = await hubStub(env, teamId).fetch("https://hub/runner/rpc", {
        method: "POST",
        body: JSON.stringify({
          kind: "file_write",
          agentId,
          name,
          ...(hasText ? { text: body.text } : { dataBase64: body.dataBase64 }),
        }),
      });
      const result = (await rpc.json()) as {
        ok?: boolean;
        name?: string;
        size?: number;
        error?: string;
      };
      if (!rpc.ok) {
        return json({ error: result.error ?? "runner_unavailable" }, { status: rpc.status });
      }
      if (result.ok === false) {
        return json({ error: result.error ?? "file rejected" }, { status: 400 });
      }
      return json(
        {
          ok: true,
          agentId,
          teamId,
          name: result.name ?? name,
          size: result.size ?? 0,
        },
        { status: 201 },
      );
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/workspace/files" && request.method === "DELETE") {
    let teamId: string;
    let agentId: string;
    let name: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId") ?? url.searchParams.get("team"));
      agentId = assertAgentId(url.searchParams.get("agentId") ?? "");
      name = assertWorkspaceRelative(url.searchParams.get("name") ?? "");
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_request" },
        { status: 400 },
      );
    }
    try {
      const rpc = await hubStub(env, teamId).fetch("https://hub/runner/rpc", {
        method: "POST",
        body: JSON.stringify({ kind: "file_delete", agentId, name }),
      });
      const body = (await rpc.json()) as { ok?: boolean; name?: string; error?: string };
      if (!rpc.ok) {
        return json({ error: body.error ?? "runner_unavailable" }, { status: rpc.status });
      }
      if (body.ok === false) {
        return json({ error: body.error ?? "file rejected" }, { status: 400 });
      }
      return json({ ok: true, agentId, teamId, name: body.name ?? name });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/workspace/mkdir" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      agentId?: string;
      name?: string;
      teamId?: string;
    };
    let teamId: string;
    let agentId: string;
    let name: string;
    try {
      teamId = resolveTeamId(body.teamId);
      agentId = assertAgentId(body.agentId ?? "");
      name = assertWorkspaceRelative(body.name ?? "");
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_request" },
        { status: 400 },
      );
    }
    try {
      const rpc = await hubStub(env, teamId).fetch("https://hub/runner/rpc", {
        method: "POST",
        body: JSON.stringify({ kind: "file_mkdir", agentId, name }),
      });
      const result = (await rpc.json()) as { ok?: boolean; name?: string; error?: string };
      if (!rpc.ok) {
        return json({ error: result.error ?? "runner_unavailable" }, { status: rpc.status });
      }
      if (result.ok === false) {
        return json({ error: result.error ?? "file rejected" }, { status: 400 });
      }
      return json({ ok: true, agentId, teamId, name: result.name ?? name }, { status: 201 });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/workspace/files/content" && request.method === "GET") {
    let teamId: string;
    let agentId: string;
    let name: string;
    let encoding = "";
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId") ?? url.searchParams.get("team"));
      agentId = assertAgentId(url.searchParams.get("agentId") ?? "");
      name = assertWorkspaceRelative(url.searchParams.get("name") ?? "");
      encoding = (url.searchParams.get("encoding") ?? "").trim();
      if (encoding && encoding !== "utf8" && encoding !== "base64") {
        throw new Error("invalid encoding");
      }
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_request" },
        { status: 400 },
      );
    }
    try {
      const rpc = await hubStub(env, teamId).fetch("https://hub/runner/rpc", {
        method: "POST",
        body: JSON.stringify({
          kind: "file_read",
          agentId,
          name,
          ...(encoding === "base64" ? { encoding: "base64" } : {}),
        }),
      });
      const body = (await rpc.json()) as {
        ok?: boolean;
        name?: string;
        size?: number;
        text?: string;
        truncated?: boolean;
        encoding?: string;
        dataBase64?: string;
        error?: string;
      };
      if (!rpc.ok) {
        return json({ error: body.error ?? "runner_unavailable" }, { status: rpc.status });
      }
      if (body.ok === false) {
        return json({ error: body.error ?? "file rejected" }, { status: 400 });
      }
      if (encoding === "base64") {
        return json({
          agentId,
          teamId,
          name: body.name ?? name,
          size: body.size ?? 0,
          encoding: "base64",
          dataBase64: body.dataBase64 ?? "",
        });
      }
      return json({
        agentId,
        teamId,
        name: body.name ?? name,
        size: body.size ?? 0,
        text: body.text ?? "",
        truncated: body.truncated === true,
      });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/files" && request.method === "GET") {
    try {
      const { results } = await env.DB.prepare(
        `SELECT id as fileId, agent_id as agentId, name, size, sha256, owner
           FROM file_meta ORDER BY created_at`,
      ).all();
      return json({ items: results });
    } catch {
      return json({ items: [] });
    }
  }

  if (path === "/v1/files" && request.method === "POST") {
    const body = (await request.json()) as FileUploadInput & { teamId?: string };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const plan = await planFileUpload(body);
    if (!plan.ok) return json({ error: plan.error }, { status: plan.status });
    try {
      const stub = hubStub(env, teamId);
      // Stream one WS-sized frame per chunk; never forward a multi-chunk mega JSON.
      for (const frame of filePutChunkFrames(plan.meta, plan.chunks)) {
        const forward = await stub.fetch("https://hub/runner/forward", {
          method: "POST",
          body: frame,
        });
        if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
      }
      try {
        await persistFileMeta(env.DB, plan.meta);
      } catch {
        /* D1 may be unbound; the runner still holds the bytes */
      }
      return json(plan.meta, { status: 201 });
    } catch {
      return json({ error: "runner_unavailable" }, { status: 503 });
    }
  }

  if (path === "/v1/marketplace/listings" && request.method === "GET") {
    return json({ items: await listMarketplace(env) });
  }

  const listingMatch = path.match(/^\/v1\/marketplace\/listings\/([^/]+)$/);
  if (listingMatch && request.method === "GET") {
    const listing = await getMarketplaceListing(env, decodeURIComponent(listingMatch[1]!));
    if (!listing) return json({ error: "not_found" }, { status: 404 });
    return json(listing);
  }

  const installMatch = path.match(/^\/v1\/marketplace\/listings\/([^/]+)\/install$/);
  if (installMatch && request.method === "POST") {
    const listing = await getMarketplaceListing(env, decodeURIComponent(installMatch[1]!));
    if (!listing) return json({ error: "not_found" }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as {
      agentId?: string;
      teamId?: string;
    };
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }

    if (listing.category === "plugins" || listing.category === "skills") {
      let agentId = body.agentId ?? "";
      try {
        agentId = assertAgentId(agentId);
      } catch {
        return json({ error: "agent_id_required" }, { status: 400 });
      }
      if (listing.category === "skills") {
        let installed;
        try {
          installed = planSkillInstall(listing, agentId);
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : "install_failed" },
            { status: 400 },
          );
        }
        try {
          const forward = await hubStub(env, teamId).fetch("https://hub/runner/forward", {
            method: "POST",
            body: JSON.stringify(skillInstallForwardBody(listing, agentId)),
          });
          if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
        } catch {
          return json({ error: "runner_unavailable" }, { status: 503 });
        }
        const now = new Date().toISOString();
        try {
          await env.DB.prepare(
            `INSERT OR REPLACE INTO agent_skills (agent_id, listing_id, slug, installed_at)
               VALUES (?, ?, ?, ?)`,
          )
            .bind(agentId, listing.id, listing.slug, now)
            .run();
        } catch {
          /* ok in tests without D1 */
        }
        return json(installed, { status: 201 });
      }

      let installed;
      try {
        installed = planPluginInstall(listing, agentId);
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : "install_failed" },
          { status: 400 },
        );
      }
      try {
        const forward = await hubStub(env, teamId).fetch("https://hub/runner/forward", {
          method: "POST",
          body: JSON.stringify(pluginInstallForwardBody(listing, agentId)),
        });
        if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
      } catch {
        return json({ error: "runner_unavailable" }, { status: 503 });
      }
      const now = new Date().toISOString();
      try {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO agent_plugins (agent_id, listing_id, slug, installed_at)
             VALUES (?, ?, ?, ?)`,
        )
          .bind(agentId, listing.id, listing.slug, now)
          .run();
      } catch {
        /* ok in tests without D1 */
      }
      return json(installed, { status: 201 });
    }

    let existingIds: string[] = [];
    try {
      const { results } = await env.DB.prepare(`SELECT id FROM agents`).all<{ id: string }>();
      existingIds = (results ?? []).map((row) => row.id);
    } catch {
      existingIds = ["agent_1"];
    }
    const installed = installFromListing(listing, existingIds);
    const now = new Date().toISOString();
    try {
      await env.DB.prepare(
        `INSERT INTO agents (id, label, provider_profile_id, workspace_path, created_at)
           VALUES (?, ?, ?, ?, ?)`,
      )
        .bind(
          installed.agent.id,
          installed.agent.label,
          installed.agent.providerProfileId,
          installed.agent.workspacePath,
          now,
        )
        .run();
    } catch {
      /* ok in tests without D1 */
    }
    return json(installed, { status: 201 });
  }

  if (path === "/v1/marketplace/submissions" && request.method === "GET") {
    const statusParam = url.searchParams.get("status");
    const status =
      statusParam === "pending" || statusParam === "approved" || statusParam === "rejected"
        ? statusParam
        : undefined;
    return json({ items: await listSubmissions(env, status) });
  }

  if (path === "/v1/marketplace/submissions" && request.method === "POST") {
    const denied = requireOperator(env, request);
    if (denied) return denied;
    const body = await request.json().catch(() => null);
    if (!isMarketplaceSubmitRequest(body)) {
      return json({ error: "invalid_submission" }, { status: 400 });
    }
    let submission: MarketplaceSubmission;
    try {
      submission = createSubmission(body);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "invalid_submission" },
        { status: 400 },
      );
    }
    const existingListing = await getMarketplaceListing(env, submission.slug);
    if (existingListing) {
      return json({ error: "slug_taken" }, { status: 409 });
    }
    await persistSubmission(env, submission);
    return json(submission, { status: 201 });
  }

  const submissionMatch = path.match(/^\/v1\/marketplace\/submissions\/([^/]+)$/);
  if (submissionMatch && request.method === "GET") {
    const submission = await getSubmission(env, decodeURIComponent(submissionMatch[1]!));
    if (!submission) return json({ error: "not_found" }, { status: 404 });
    return json(submission);
  }

  const approveMatch = path.match(/^\/v1\/marketplace\/submissions\/([^/]+)\/approve$/);
  if (approveMatch && request.method === "POST") {
    const denied = requireOperator(env, request);
    if (denied) return denied;
    const submission = await getSubmission(env, decodeURIComponent(approveMatch[1]!));
    if (!submission) return json({ error: "not_found" }, { status: 404 });
    let approved;
    try {
      approved = approveSubmission(submission);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "not_pending" }, { status: 409 });
    }
    const existingListing = await getMarketplaceListing(env, approved.listing.slug);
    if (existingListing && existingListing.id !== approved.listing.id) {
      return json({ error: "slug_taken" }, { status: 409 });
    }
    await persistApprovedListing(env, approved.listing);
    await persistSubmission(env, approved.submission);
    return json({ submission: approved.submission, listing: approved.listing });
  }

  const rejectMatch = path.match(/^\/v1\/marketplace\/submissions\/([^/]+)\/reject$/);
  if (rejectMatch && request.method === "POST") {
    const denied = requireOperator(env, request);
    if (denied) return denied;
    const submission = await getSubmission(env, decodeURIComponent(rejectMatch[1]!));
    if (!submission) return json({ error: "not_found" }, { status: 404 });
    let rejected;
    try {
      rejected = rejectSubmission(submission);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "not_pending" }, { status: 409 });
    }
    await persistSubmission(env, rejected);
    return json(rejected);
  }

  if (path === "/v1/runner/ws") {
    let teamId: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("team"));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const token = bearerToken(request);
    const allowed = await verifyRunnerJoin(env, teamId, token);
    if (!allowed) {
      return new Response("unauthorized", { status: 401 });
    }
    const stub = hubStub(env, teamId);
    // CF Request vs bun-types RequestInit disagree on referrerPolicy; pass through as init.
    return stub.fetch(new Request("https://hub/ws/runner", request as unknown as RequestInit));
  }

  if (path === "/v1/sessions/ws") {
    let teamId: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("team") ?? url.searchParams.get("sessionId"));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const stub = hubStub(env, teamId);
    return stub.fetch(new Request("https://hub/ws/client", request as unknown as RequestInit));
  }

  if (path === "/v1/sessions" && request.method === "GET") {
    let teamId: string;
    try {
      teamId = resolveTeamId(url.searchParams.get("teamId"));
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const agentId = url.searchParams.get("agentId")?.trim() ?? "";
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : undefined;
    try {
      const items = await listChatSessions(env.DB, { agentId, teamId, limit });
      return json({ items });
    } catch {
      return json({ items: [] });
    }
  }

  const sessionMatch = path.match(/^\/v1\/sessions\/([^/]+)$/);
  if (sessionMatch && request.method === "DELETE") {
    const sessionId = decodeURIComponent(sessionMatch[1] ?? "").trim();
    if (!sessionId || sessionId === "ws") {
      return json({ error: "session_id_required" }, { status: 400 });
    }
    try {
      const deleted = await deleteChatSession(env.DB, sessionId);
      if (deleted === 0) return json({ error: "not_found" }, { status: 404 });
      return json({ ok: true, sessionId, deleted });
    } catch {
      return json({ error: "not_found" }, { status: 404 });
    }
  }

  const turnsMatch = path.match(/^\/v1\/sessions\/([^/]+)\/turns$/);
  if (turnsMatch && request.method === "GET") {
    const sessionId = decodeURIComponent(turnsMatch[1] ?? "").trim();
    if (!sessionId) {
      return json({ error: "session_id_required" }, { status: 400 });
    }
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw ? Number(limitRaw) : CHAT_TURN_LIMIT_DEFAULT;
    try {
      const turns = await loadChatTurns(env.DB, sessionId, limit);
      return json({ sessionId, turns });
    } catch {
      return json({ sessionId, turns: [] });
    }
  }

  if (path === "/v1/chat/stream" && request.method === "POST") {
    const body = (await request.json()) as ChatStreamRequest;
    let teamId: string;
    try {
      teamId = resolveTeamId(body.teamId);
    } catch {
      return json({ error: "invalid_team_id" }, { status: 400 });
    }
    const sessionId = body.sessionId || crypto.randomUUID();
    const stub = hubStub(env, teamId);
    const headerLastId = Number(request.headers.get("Last-Event-ID") ?? "");
    const bodyLastId = typeof body.lastEventId === "number" ? body.lastEventId : 0;
    const lastEventId =
      Number.isFinite(headerLastId) && headerLastId > 0
        ? Math.floor(headerLastId)
        : Number.isFinite(bodyLastId) && bodyLastId > 0
          ? Math.floor(bodyLastId)
          : 0;
    const resume = body.resume === true || Boolean(request.headers.get("Last-Event-ID")?.trim());
    if (resume) {
      try {
        return await stub.fetch(
          `https://hub/chat/resume?sessionId=${encodeURIComponent(sessionId)}&after=${lastEventId}`,
        );
      } catch {
        return json({ error: "resume_unavailable" }, { status: 503 });
      }
    }

    const profile = await resolveProfile(env, body.providerProfileId);
    if (!profile) {
      return json({ error: "unknown_provider" }, { status: 400 });
    }
    const model = body.model || profile.model;
    // Runner lives on the team hub; forward + broadcast there (not per-session DO).

    const userContent = latestUserContent(body.messages);
    if (userContent) {
      try {
        await appendChatTurnUnlessDuplicate(env.DB, {
          sessionId,
          agentId: body.agentId,
          teamId,
          role: "user",
          content: userContent,
        });
      } catch {
        /* D1 optional in unit tests */
      }
    }

    const encoder = new TextEncoder();
    let clientGone = false;
    let localEventId = 0;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let assistantText = "";
        const send = async (event: BotBoxEvent) => {
          if (event.type === "delta" && typeof event.text === "string") {
            assistantText += event.text;
          }
          if (event.type === "done" && assistantText) {
            try {
              await appendChatTurnUnlessDuplicate(env.DB, {
                sessionId,
                agentId: body.agentId,
                teamId,
                role: "assistant",
                content: assistantText,
              });
            } catch {
              /* D1 optional in unit tests */
            }
            assistantText = "";
          }
          if (event.type === "error") {
            assistantText = "";
          }
          localEventId += 1;
          let eventId = localEventId;
          try {
            const recorded = await stub.fetch("https://hub/broadcast", {
              method: "POST",
              body: JSON.stringify(event),
            });
            const payload = (await recorded.json()) as { eventId?: unknown };
            if (typeof payload.eventId === "number" && payload.eventId > 0) {
              eventId = payload.eventId;
              localEventId = eventId;
            }
          } catch {
            /* hub optional in unit tests */
          }
          if (!clientGone) {
            try {
              controller.enqueue(encoder.encode(formatSse(eventId, event)));
            } catch {
              clientGone = true;
            }
          }
        };

        if (profile.route === "runner") {
          try {
            const forward = await stub.fetch("https://hub/runner/forward", {
              method: "POST",
              body: JSON.stringify({
                kind: "chat_stream",
                ...body,
                model,
                baseUrl: profile.baseUrl,
                secretName: profile.secretName,
                presetId: profile.presetId,
                driver: driverFor(profile.presetId),
              }),
            });
            if (!forward.ok) {
              await send({
                type: "error",
                sessionId,
                agentId: body.agentId,
                code: "runner_unavailable",
                message: "runner not connected",
              });
              if (!clientGone) controller.close();
              return;
            }
            await send({
              type: "runner_status",
              runnerId: "runner_default",
              status: "connected",
              detail: "forwarded",
            });
            if (!clientGone) controller.close();
            return;
          } catch (err) {
            await send({
              type: "error",
              sessionId,
              agentId: body.agentId,
              code: "runner_error",
              message: err instanceof Error ? err.message : "runner error",
            });
            if (!clientGone) controller.close();
            return;
          }
        }

        if (!isAllowedCloudBaseUrl(profile.baseUrl)) {
          await send({
            type: "error",
            sessionId,
            agentId: body.agentId,
            code: "rejected_base_url",
            message: "cloud base URL must be https or a loopback/LAN http host",
          });
          if (!clientGone) controller.close();
          return;
        }
        if (!isCloudProviderSecretName(profile.secretName)) {
          await send({
            type: "error",
            sessionId,
            agentId: body.agentId,
            code: "rejected_secret",
            message: "secret name is not an allowed provider key",
          });
          if (!clientGone) controller.close();
          return;
        }

        const apiKey = (await resolveSecret(env, profile.secretName)) ?? "";
        if (!apiKey) {
          await send({
            type: "error",
            sessionId,
            agentId: body.agentId,
            code: "missing_secret",
            message: `secret ${profile.secretName || "(unnamed)"} is not set`,
          });
          if (!clientGone) controller.close();
          return;
        }

        await streamOpenAiCompatible({
          baseUrl: profile.baseUrl,
          apiKey,
          model,
          messages: body.messages,
          sessionId,
          agentId: body.agentId,
          onEvent: send,
        });
        if (!clientGone) controller.close();
      },
      cancel() {
        clientGone = true;
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  }

  return json({ error: "not_found" }, { status: 404 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return applyCors(request, new Response(null, { status: 204 }));
    }
    return applyCors(request, await routeRequest(request, env));
  },
};
