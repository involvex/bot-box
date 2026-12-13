import {
  assertAgentId,
  assertWorkspaceRelative,
  getPreset,
  isMarketplaceSubmitRequest,
  type BotBoxEvent,
  type ChatStreamRequest,
  type ProviderDriver,
  type ProviderProfile,
  type QueueStatusEvent,
} from "@botbox/protocol";
import { persistFileMeta, planFileUpload, type FileUploadInput } from "./files.ts";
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
import { SessionHub, type Env } from "./session-hub.ts";

export { SessionHub };
export type { Env };

function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function hubStub(env: Env, sessionId: string) {
  const id = env.SESSION_HUB.idFromName(sessionId);
  return env.SESSION_HUB.get(id);
}

async function resolveSecret(env: Env, secretName: string): Promise<string | undefined> {
  if (!secretName) return undefined;
  const bag = env as Record<string, string | undefined>;
  return bag[secretName];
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

async function ensureSeed(env: Env) {
  const count = await env.DB.prepare(`SELECT COUNT(*) as c FROM provider_profiles`).first<{ c: number }>();
  if ((count?.c ?? 0) > 0) return;
  const now = new Date().toISOString();
  for (const preset of [
    getPreset("openai"),
    getPreset("kilo"),
    getPreset("gemini"),
    getPreset("xai"),
    getPreset("opencode-local"),
  ]) {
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
    const stmt = status
      ? env.DB.prepare(query).bind(status)
      : env.DB.prepare(query);
    const { results } = await stmt.all();
    if (results) {
      return results.map((row) => submissionFromRow(row as Record<string, unknown>));
    }
  } catch {
    /* D1 unbound */
  }
  return listMemorySubmissions(status);
}

async function getSubmission(
  env: Env,
  idOrSlug: string,
): Promise<MarketplaceSubmission | null> {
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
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
        return json({ items: results });
      } catch {
        return json({ items: [defaultProfile()] });
      }
    }

    if (path === "/v1/agents" && request.method === "GET") {
      try {
        const { results } = await env.DB.prepare(
          `SELECT id, label, provider_profile_id as providerProfileId, workspace_path as workspacePath
           FROM agents ORDER BY created_at`,
        ).all();
        return json({ items: results });
      } catch {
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
    }

    if (path === "/v1/pair" && request.method === "POST") {
      const code = crypto.randomUUID().slice(0, 8).toUpperCase();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      const createdAt = new Date().toISOString();
      try {
        await env.DB.prepare(
          `INSERT INTO pairing (code, expires_at, created_at) VALUES (?, ?, ?)`,
        )
          .bind(code, expiresAt, createdAt)
          .run();
      } catch {
        /* ok in tests without D1 */
      }
      return json({ code, expiresAt });
    }

    if (path === "/v1/pair/complete" && request.method === "POST") {
      const body = (await request.json()) as { code?: string };
      if (!body.code) return json({ error: "code_required" }, { status: 400 });
      const deviceId = crypto.randomUUID();
      const token = crypto.randomUUID().replace(/-/g, "");
      try {
        await env.DB.prepare(
          `UPDATE pairing SET device_id = ?, token = ? WHERE code = ? AND expires_at > ?`,
        )
          .bind(deviceId, token, body.code, new Date().toISOString())
          .run();
      } catch {
        /* ok in tests */
      }
      return json({ deviceId, token });
    }

    if (path === "/v1/queues" && request.method === "POST") {
      const body = (await request.json()) as { agentId?: string; detail?: string };
      const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
      const now = new Date().toISOString();
      const event: QueueStatusEvent = {
        type: "queue_status",
        taskId,
        agentId: body.agentId ?? "agent_1",
        status: "pending",
        detail: body.detail ?? "awaiting approval",
      };
      try {
        await env.DB.prepare(
          `INSERT INTO tasks (id, agent_id, status, detail, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
          .bind(taskId, event.agentId, event.status, event.detail ?? "", now, now)
          .run();
      } catch {
        /* ok */
      }
      const stub = hubStub(env, "global");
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
      const kind = action === "approve" ? "queue_approve" : "queue_reject";
      try {
        const forward = await hubStub(env, "global").fetch("https://hub/runner/forward", {
          method: "POST",
          body: JSON.stringify({ kind, taskId }),
        });
        if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
      } catch {
        return json({ error: "runner_unavailable" }, { status: 503 });
      }
      const status = action === "approve" ? "approved" : "rejected";
      try {
        await env.DB.prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?`)
          .bind(status, new Date().toISOString(), taskId)
          .run();
      } catch {
        /* ok without D1 */
      }
      return json({ ok: true, taskId, status }, { status: 202 });
    }

    if (path === "/v1/messages" && request.method === "POST") {
      const body = (await request.json()) as {
        fromAgentId?: string;
        toAgentId?: string;
        body?: string;
      };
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
      const stub = hubStub(env, "global");
      await stub.fetch("https://hub/broadcast", {
        method: "POST",
        body: JSON.stringify(event),
      });
      return json(event, { status: 201 });
    }

    if (path === "/v1/files/pull" && request.method === "POST") {
      const body = (await request.json()) as { agentId?: string; name?: string };
      try {
        assertAgentId(body.agentId ?? "");
        assertWorkspaceRelative(body.name ?? "");
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : "invalid file name" },
          { status: 400 },
        );
      }
      try {
        const forward = await hubStub(env, "global").fetch("https://hub/runner/forward", {
          method: "POST",
          body: JSON.stringify({ kind: "file_get", agentId: body.agentId, name: body.name }),
        });
        if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
      } catch {
        return json({ error: "runner_unavailable" }, { status: 503 });
      }
      return json({ ok: true }, { status: 202 });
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
      const body = (await request.json()) as FileUploadInput;
      const plan = await planFileUpload(body);
      if (!plan.ok) return json({ error: plan.error }, { status: plan.status });
      try {
        const stub = hubStub(env, "global");
        const forward = await stub.fetch("https://hub/runner/forward", {
          method: "POST",
          body: JSON.stringify({
            kind: "file_put",
            fileId: plan.meta.fileId,
            agentId: plan.meta.agentId,
            name: plan.meta.name,
            owner: plan.meta.owner,
            chunks: plan.chunks,
          }),
        });
        if (!forward.ok) return json({ error: "runner_unavailable" }, { status: 503 });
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
      const body = (await request.json().catch(() => ({}))) as { agentId?: string };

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
            const forward = await hubStub(env, "global").fetch("https://hub/runner/forward", {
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
          const forward = await hubStub(env, "global").fetch("https://hub/runner/forward", {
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
      const submission = await getSubmission(env, decodeURIComponent(approveMatch[1]!));
      if (!submission) return json({ error: "not_found" }, { status: 404 });
      let approved;
      try {
        approved = approveSubmission(submission);
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : "not_pending" },
          { status: 409 },
        );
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
      const submission = await getSubmission(env, decodeURIComponent(rejectMatch[1]!));
      if (!submission) return json({ error: "not_found" }, { status: 404 });
      let rejected;
      try {
        rejected = rejectSubmission(submission);
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : "not_pending" },
          { status: 409 },
        );
      }
      await persistSubmission(env, rejected);
      return json(rejected);
    }

    if (path === "/v1/runner/ws") {
      const stub = hubStub(env, "global");
      return stub.fetch(new Request("https://hub/ws/runner", request));
    }

    if (path === "/v1/sessions/ws") {
      const sessionId = url.searchParams.get("sessionId") ?? "global";
      const stub = hubStub(env, sessionId);
      return stub.fetch(new Request("https://hub/ws/client", request));
    }

    if (path === "/v1/chat/stream" && request.method === "POST") {
      const body = (await request.json()) as ChatStreamRequest;
      const profile =
        (await loadProfile(env, body.providerProfileId).catch(() => null)) ?? defaultProfile();
      const model = body.model || profile.model;
      const sessionId = body.sessionId || crypto.randomUUID();
      const stub = hubStub(env, sessionId);

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = async (event: BotBoxEvent) => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            try {
              await stub.fetch("https://hub/broadcast", {
                method: "POST",
                body: JSON.stringify(event),
              });
            } catch {
              /* hub optional in unit tests */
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
                controller.close();
                return;
              }
              await send({
                type: "runner_status",
                runnerId: "runner_default",
                status: "connected",
                detail: "forwarded",
              });
              controller.close();
              return;
            } catch (err) {
              await send({
                type: "error",
                sessionId,
                agentId: body.agentId,
                code: "runner_error",
                message: err instanceof Error ? err.message : "runner error",
              });
              controller.close();
              return;
            }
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
            controller.close();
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
          controller.close();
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
  },
};
