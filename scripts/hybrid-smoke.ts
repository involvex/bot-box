#!/usr/bin/env bun
/**
 * Local hybrid smoke: start worker + runner, assert /v1/health, a connected
 * runner on the default team, workspace put/list/read/mkdir/rm/base64, both chat
 * routes (cloud SSE + runner WS), and session list/delete, then tear down.
 *
 * Env:
 *   BOTBOX_SMOKE_PORT — worker port (default 18787, avoids colliding with 8787)
 *   BOTBOX_SMOKE_TIMEOUT_MS — overall deadline (default 120000)
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PORT = Number(process.env.BOTBOX_SMOKE_PORT ?? "18787");
const WORKER_URL = `http://127.0.0.1:${PORT}`;
const TEAM_ID = process.env.BOTBOX_TEAM_ID ?? "global";
const TIMEOUT_MS = Number(process.env.BOTBOX_SMOKE_TIMEOUT_MS ?? "120000");
const POLL_MS = 500;

type Child = {
  label: string;
  proc: ReturnType<typeof Bun.spawn>;
};

const children: Child[] = [];
let workspaceRoot = "";
let cloudStub: ReturnType<typeof Bun.serve> | undefined;
const CLOUD_SMOKE_TEXT = "hello from cloud smoke";
const RUNNER_SMOKE_TEXT = "hello from runner smoke";
const CLOUD_SESSION_ID = "ses_agent_1_smoke_cloud";
const RUNNER_SESSION_ID = "ses_agent_cli_smoke";

function log(msg: string) {
  console.log(`[smoke] ${msg}`);
}

function fail(msg: string): never {
  console.error(`[smoke] FAIL: ${msg}`);
  cleanup();
  process.exit(1);
}

function spawnLogged(
  label: string,
  cmd: string[],
  opts: { cwd: string; env?: Record<string, string | undefined> },
): Child {
  const proc = Bun.spawn(cmd, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const child: Child = { label, proc };
  children.push(child);
  const pump = async (stream: ReadableStream<Uint8Array> | null, prefix: string) => {
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line) console.log(`[${prefix}] ${line}`);
      }
    }
  };
  void pump(proc.stdout, label);
  void pump(proc.stderr, label);
  return child;
}

function cleanup() {
  for (const child of children.splice(0).reverse()) {
    try {
      child.proc.kill();
    } catch {
      /* already gone */
    }
  }
  if (cloudStub) {
    try {
      cloudStub.stop(true);
    } catch {
      /* already gone */
    }
    cloudStub = undefined;
  }
  if (workspaceRoot) {
    try {
      rmSync(workspaceRoot, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    workspaceRoot = "";
  }
}

function startCloudStub(): { baseUrl: string } {
  cloudStub = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname.endsWith("/chat/completions")) {
        const sse =
          `data: ${JSON.stringify({ choices: [{ delta: { content: CLOUD_SMOKE_TEXT } }] })}\n\n` +
          "data: [DONE]\n\n";
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { baseUrl: `http://127.0.0.1:${cloudStub.port}/v1` };
}

function writeCliProvider(dir: string): string {
  const script = join(dir, "smoke-cli-provider.ts");
  writeFileSync(
    script,
    `await Bun.stdin.text();\nconsole.log(${JSON.stringify(RUNNER_SMOKE_TEXT)});\n`,
  );
  if (process.platform === "win32") {
    const cmd = join(dir, "smoke-cli-provider.cmd");
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${script}"\r\n`);
    return cmd;
  }
  const wrapper = join(dir, "smoke-cli-provider.sh");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
  chmodSync(wrapper, 0o755);
  return wrapper;
}

async function readChatSse(
  body: Record<string, unknown>,
): Promise<{ status: number; text: string }> {
  const res = await fetch(`${WORKER_URL}/v1/chat/stream`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

function waitForChatEvents(
  ws: WebSocket,
  sessionId: string,
  label: string,
  deadline: number,
): Promise<{ delta: string; done: boolean }> {
  return new Promise((resolve, reject) => {
    let delta = "";
    const timer = setTimeout(
      () => reject(new Error(`${label} missed runner chat delta/done`)),
      Math.max(1, deadline - Date.now()),
    );
    ws.addEventListener("message", (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as {
          type?: string;
          sessionId?: string;
          text?: string;
        };
        if (parsed.sessionId && parsed.sessionId !== sessionId) return;
        if (parsed.type === "delta" && typeof parsed.text === "string") {
          delta += parsed.text;
        }
        if (parsed.type === "done") {
          clearTimeout(timer);
          resolve({ delta, done: true });
        }
        if (parsed.type === "error") {
          clearTimeout(timer);
          reject(new Error(`${label} runner chat error: ${String(event.data)}`));
        }
      } catch {
        /* ignore non-json frames */
      }
    });
  });
}

async function waitUntil(label: string, fn: () => Promise<boolean>, deadline: number) {
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch {
      /* retry */
    }
    await Bun.sleep(POLL_MS);
  }
  fail(`timed out waiting for ${label}`);
}

async function fetchJson<T>(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${WORKER_URL}${path}`, init);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function waitForOpen(ws: WebSocket, label: string, deadline: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} open timed out`)),
      Math.max(1, deadline - Date.now()),
    );
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`${label} failed to open`));
    });
  });
}

function waitForAgentMsg(
  ws: WebSocket,
  body: string,
  label: string,
  deadline: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} missed agent_msg`)),
      Math.max(1, deadline - Date.now()),
    );
    ws.addEventListener("message", (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as { type?: string; body?: string };
        if (parsed.type === "agent_msg" && parsed.body === body) {
          clearTimeout(timer);
          resolve();
        }
      } catch {
        /* ignore non-json frames */
      }
    });
  });
}

async function assertTwoClientsSeeAgentMsg(deadline: number) {
  const url = `ws://127.0.0.1:${PORT}/v1/sessions/ws?team=${encodeURIComponent(TEAM_ID)}`;
  const first = new WebSocket(url);
  const second = new WebSocket(url);
  try {
    await Promise.all([
      waitForOpen(first, "ws-a", deadline),
      waitForOpen(second, "ws-b", deadline),
    ]);
    const body = "smoke-live-ws";
    const seen = Promise.all([
      waitForAgentMsg(first, body, "ws-a", deadline),
      waitForAgentMsg(second, body, "ws-b", deadline),
    ]);
    const posted = await fetchJson<{ type?: string; body?: string }>("/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromAgentId: "agent_1",
        toAgentId: "agent_2",
        body,
        teamId: TEAM_ID,
      }),
    });
    if (posted.status !== 201) {
      fail(`live ws message post failed: HTTP ${posted.status} ${JSON.stringify(posted.body)}`);
    }
    await seen;
    log("live ws ok (two clients saw agent_msg)");
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  } finally {
    first.close();
    second.close();
  }
}

const AGENT_ID = "agent_1";
const SMOKE_FILE = "smoke-upload.txt";
const SMOKE_TEXT = "hybrid-smoke workspace put";

async function main() {
  const deadline = Date.now() + TIMEOUT_MS;
  workspaceRoot = mkdtempSync(join(tmpdir(), "botbox-smoke-"));

  log(`worker ${WORKER_URL}; team ${TEAM_ID}; timeout ${TIMEOUT_MS}ms`);

  const migrate = Bun.spawnSync({
    cmd: [
      "node",
      join(ROOT, "packages", "worker", "node_modules", "cf", "bin", "cf"),
      "d1",
      "migrations",
      "apply",
      "46e826a6-4d08-473f-998a-20ea48671c2c",
      "--local",
      "--dir",
      "migrations",
    ],
    cwd: join(ROOT, "packages", "worker"),
    stdout: "inherit",
    stderr: "inherit",
  });
  if (migrate.exitCode !== 0) fail("local D1 migrations failed");

  spawnLogged(
    "worker",
    [
      "node",
      join(ROOT, "packages", "worker", "node_modules", "cf", "bin", "cf"),
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(PORT),
    ],
    { cwd: join(ROOT, "packages", "worker") },
  );

  await waitUntil(
    "worker /v1/health",
    async () => {
      const { status, body } = await fetchJson<{ ok?: boolean }>("/v1/health");
      return status === 200 && body.ok === true;
    },
    deadline,
  );

  log("worker health ok");

  // Touch a seeded route so D1 ensureSeed creates the global team before the runner joins.
  await waitUntil(
    `seeded /v1/teams/${TEAM_ID}`,
    async () => {
      const { status, body } = await fetchJson<{ id?: string }>(
        `/v1/teams/${encodeURIComponent(TEAM_ID)}`,
      );
      return status === 200 && body.id === TEAM_ID;
    },
    deadline,
  );

  log(`team ${TEAM_ID} present`);

  const cliProvider = writeCliProvider(workspaceRoot);
  const stub = startCloudStub();
  log(`cloud stub ${stub.baseUrl}`);

  spawnLogged("runner", ["bun", "run", "./src/cli.ts"], {
    cwd: join(ROOT, "packages", "runner"),
    env: {
      BOTBOX_WORKER_URL: WORKER_URL,
      BOTBOX_TEAM_ID: TEAM_ID,
      BOTBOX_RUNNER_TOKEN: "",
      BOTBOX_RUNNER_ID: "runner_smoke",
      BOTBOX_WORKSPACE_ROOT: workspaceRoot,
      BOTBOX_APPROVAL: "allow",
      BOTBOX_CLI_PROVIDER: cliProvider,
    },
  });

  await waitUntil(
    "runner connected",
    async () => {
      const { status, body } = await fetchJson<{ runnerStatus?: string }>(
        `/v1/teams/${encodeURIComponent(TEAM_ID)}`,
      );
      return status === 200 && body.runnerStatus === "connected";
    },
    deadline,
  );

  const { body: team } = await fetchJson<{
    runnerStatus?: string;
    runnerId?: string;
  }>(`/v1/teams/${encodeURIComponent(TEAM_ID)}`);

  log(`runner connected (runnerId=${team.runnerId ?? "?"}, status=${team.runnerStatus})`);

  const put = await fetchJson<{
    ok?: boolean;
    name?: string;
    size?: number;
    error?: string;
  }>("/v1/workspace/files", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      agentId: AGENT_ID,
      name: SMOKE_FILE,
      text: SMOKE_TEXT,
      teamId: TEAM_ID,
    }),
  });
  if (put.status !== 201 || put.body.ok !== true || put.body.name !== SMOKE_FILE) {
    fail(`workspace put failed: HTTP ${put.status} ${JSON.stringify(put.body)}`);
  }
  log(`put ${SMOKE_FILE} (${put.body.size ?? "?"} B)`);

  const list = await fetchJson<{
    items?: Array<{ name?: string; kind?: string }>;
    error?: string;
  }>(
    `/v1/workspace/files?agentId=${encodeURIComponent(AGENT_ID)}&teamId=${encodeURIComponent(TEAM_ID)}`,
  );
  if (list.status !== 200 || !Array.isArray(list.body.items)) {
    fail(`workspace list failed: HTTP ${list.status} ${JSON.stringify(list.body)}`);
  }
  if (!list.body.items.some((item) => item.name === SMOKE_FILE && item.kind !== "dir")) {
    fail(`workspace list missing ${SMOKE_FILE}: ${JSON.stringify(list.body.items)}`);
  }
  log(`list ok (${list.body.items.length} entries)`);

  const content = await fetchJson<{
    text?: string;
    name?: string;
    error?: string;
  }>(
    `/v1/workspace/files/content?agentId=${encodeURIComponent(AGENT_ID)}&name=${encodeURIComponent(SMOKE_FILE)}&teamId=${encodeURIComponent(TEAM_ID)}`,
  );
  if (content.status !== 200 || content.body.text !== SMOKE_TEXT) {
    fail(`workspace read failed: HTTP ${content.status} ${JSON.stringify(content.body)}`);
  }
  log(`read ok (${content.body.name ?? SMOKE_FILE})`);

  const mkdir = await fetchJson<{ ok?: boolean; name?: string; error?: string }>(
    "/v1/workspace/mkdir",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: AGENT_ID, name: "smoke-dir", teamId: TEAM_ID }),
    },
  );
  if (mkdir.status !== 201 || mkdir.body.ok !== true || mkdir.body.name !== "smoke-dir") {
    fail(`workspace mkdir failed: HTTP ${mkdir.status} ${JSON.stringify(mkdir.body)}`);
  }
  const afterMkdir = await fetchJson<{ items?: Array<{ name?: string; kind?: string }> }>(
    `/v1/workspace/files?agentId=${encodeURIComponent(AGENT_ID)}&teamId=${encodeURIComponent(TEAM_ID)}`,
  );
  if (!afterMkdir.body.items?.some((item) => item.name === "smoke-dir" && item.kind === "dir")) {
    fail(`workspace list missing smoke-dir: ${JSON.stringify(afterMkdir.body.items)}`);
  }
  log("mkdir ok (smoke-dir)");

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const pngPut = await fetchJson<{ ok?: boolean; size?: number; error?: string }>(
    "/v1/workspace/files",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId: AGENT_ID,
        name: "smoke.png",
        dataBase64: png.toString("base64"),
        teamId: TEAM_ID,
      }),
    },
  );
  if (pngPut.status !== 201 || pngPut.body.ok !== true) {
    fail(`workspace png put failed: HTTP ${pngPut.status} ${JSON.stringify(pngPut.body)}`);
  }
  const pngRead = await fetchJson<{
    encoding?: string;
    dataBase64?: string;
    size?: number;
    error?: string;
  }>(
    `/v1/workspace/files/content?agentId=${encodeURIComponent(AGENT_ID)}&name=smoke.png&teamId=${encodeURIComponent(TEAM_ID)}&encoding=base64`,
  );
  if (
    pngRead.status !== 200 ||
    pngRead.body.encoding !== "base64" ||
    pngRead.body.dataBase64 !== png.toString("base64")
  ) {
    fail(`workspace png read failed: HTTP ${pngRead.status} ${JSON.stringify(pngRead.body)}`);
  }
  log(`png base64 ok (${pngRead.body.size ?? png.length} B)`);

  const removed = await fetchJson<{ ok?: boolean; name?: string; error?: string }>(
    `/v1/workspace/files?agentId=${encodeURIComponent(AGENT_ID)}&name=${encodeURIComponent(SMOKE_FILE)}&teamId=${encodeURIComponent(TEAM_ID)}`,
    { method: "DELETE" },
  );
  if (removed.status !== 200 || removed.body.ok !== true) {
    fail(`workspace delete failed: HTTP ${removed.status} ${JSON.stringify(removed.body)}`);
  }
  const afterRm = await fetchJson<{ items?: Array<{ name?: string }> }>(
    `/v1/workspace/files?agentId=${encodeURIComponent(AGENT_ID)}&teamId=${encodeURIComponent(TEAM_ID)}`,
  );
  if (afterRm.body.items?.some((item) => item.name === SMOKE_FILE)) {
    fail(`workspace list still has ${SMOKE_FILE}: ${JSON.stringify(afterRm.body.items)}`);
  }
  log(`rm ok (${SMOKE_FILE} gone)`);

  await assertTwoClientsSeeAgentMsg(deadline);
  await assertCloudChatRoute(stub.baseUrl);
  await assertRunnerChatRoute(deadline);
  await assertSessionListAndDelete();
  log(
    "ok — health + runner + workspace put/list/read/mkdir/rm/base64 + live ws + cloud/runner chat + sessions",
  );
  cleanup();
  process.exit(0);
}

async function assertCloudChatRoute(baseUrl: string) {
  const secret = await fetchJson<{ name?: string; set?: boolean; error?: string }>("/v1/secrets", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "CUSTOM_API_KEY", value: "smoke-custom-key" }),
  });
  if (secret.status !== 200 || secret.body.set !== true) {
    fail(`custom secret overlay failed: HTTP ${secret.status} ${JSON.stringify(secret.body)}`);
  }

  const profile = await fetchJson<{ id?: string; error?: string }>("/v1/providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      presetId: "custom",
      baseUrl,
      model: "smoke-model",
      secretName: "CUSTOM_API_KEY",
    }),
  });
  if (profile.status !== 201 || profile.body.id !== "profile_custom") {
    fail(`custom profile upsert failed: HTTP ${profile.status} ${JSON.stringify(profile.body)}`);
  }

  const streamed = await readChatSse({
    sessionId: CLOUD_SESSION_ID,
    agentId: AGENT_ID,
    providerProfileId: "profile_custom",
    teamId: TEAM_ID,
    messages: [{ role: "user", content: "cloud smoke ping" }],
  });
  if (streamed.status !== 200) {
    fail(`cloud chat stream failed: HTTP ${streamed.status} ${streamed.text}`);
  }
  if (!streamed.text.includes('"type":"delta"') || !streamed.text.includes(CLOUD_SMOKE_TEXT)) {
    fail(`cloud chat missing delta: ${streamed.text}`);
  }
  if (!streamed.text.includes('"type":"done"')) {
    fail(`cloud chat missing done: ${streamed.text}`);
  }

  const turns = await fetchJson<{
    sessionId?: string;
    turns?: Array<{ role?: string; content?: string }>;
  }>(`/v1/sessions/${encodeURIComponent(CLOUD_SESSION_ID)}/turns?limit=40`);
  const roles = (turns.body.turns ?? []).map((turn) => `${turn.role}:${turn.content}`);
  if (
    turns.status !== 200 ||
    !roles.includes("user:cloud smoke ping") ||
    !roles.includes(`assistant:${CLOUD_SMOKE_TEXT}`)
  ) {
    fail(`cloud chat turns not persisted: HTTP ${turns.status} ${JSON.stringify(turns.body)}`);
  }
  log("cloud chat ok (SSE delta → done + persisted turns)");
}

async function assertRunnerChatRoute(deadline: number) {
  const created = await fetchJson<{ id?: string; error?: string }>("/v1/agents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      label: "Smoke CLI",
      providerProfileId: "profile_cli-local",
      workspacePath: "~/BotBox/Agents/smoke_cli",
    }),
  });
  if (created.status !== 201 || !created.body.id) {
    fail(`cli agent create failed: HTTP ${created.status} ${JSON.stringify(created.body)}`);
  }
  const agentId = created.body.id;
  const url = `ws://127.0.0.1:${PORT}/v1/sessions/ws?team=${encodeURIComponent(TEAM_ID)}`;
  const ws = new WebSocket(url);
  try {
    await waitForOpen(ws, "runner-chat-ws", deadline);
    const seen = waitForChatEvents(ws, RUNNER_SESSION_ID, "runner-chat-ws", deadline);
    const streamed = await readChatSse({
      sessionId: RUNNER_SESSION_ID,
      agentId,
      providerProfileId: "profile_cli-local",
      teamId: TEAM_ID,
      messages: [{ role: "user", content: "runner smoke ping" }],
    });
    if (streamed.status !== 200) {
      fail(`runner chat stream failed: HTTP ${streamed.status} ${streamed.text}`);
    }
    if (streamed.text.includes('"type":"error"')) {
      fail(`runner chat SSE error: ${streamed.text}`);
    }
    const events = await seen;
    if (!events.done || !events.delta.includes(RUNNER_SMOKE_TEXT)) {
      fail(`runner chat WS missing delta/done: ${JSON.stringify(events)}`);
    }
    log(`runner chat ok (WS delta → done, agent ${agentId})`);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  } finally {
    ws.close();
  }
}

async function assertSessionListAndDelete() {
  const listed = await fetchJson<{
    items?: Array<{ sessionId?: string; preview?: string; agentId?: string }>;
  }>(`/v1/sessions?agentId=${encodeURIComponent(AGENT_ID)}&teamId=${encodeURIComponent(TEAM_ID)}`);
  if (listed.status !== 200 || !Array.isArray(listed.body.items)) {
    fail(`session list failed: HTTP ${listed.status} ${JSON.stringify(listed.body)}`);
  }
  const cloud = listed.body.items.find((item) => item.sessionId === CLOUD_SESSION_ID);
  if (!cloud || cloud.preview !== "cloud smoke ping") {
    fail(`session list missing cloud session: ${JSON.stringify(listed.body.items)}`);
  }
  log(`session list ok (${listed.body.items.length} for ${AGENT_ID})`);

  const removed = await fetchJson<{ ok?: boolean; sessionId?: string; error?: string }>(
    `/v1/sessions/${encodeURIComponent(CLOUD_SESSION_ID)}`,
    { method: "DELETE" },
  );
  if (removed.status !== 200 || removed.body.ok !== true) {
    fail(`session delete failed: HTTP ${removed.status} ${JSON.stringify(removed.body)}`);
  }
  const after = await fetchJson<{ items?: Array<{ sessionId?: string }> }>(
    `/v1/sessions?agentId=${encodeURIComponent(AGENT_ID)}&teamId=${encodeURIComponent(TEAM_ID)}`,
  );
  if (after.body.items?.some((item) => item.sessionId === CLOUD_SESSION_ID)) {
    fail(`session list still has ${CLOUD_SESSION_ID}: ${JSON.stringify(after.body.items)}`);
  }
  log(`session delete ok (${CLOUD_SESSION_ID} gone)`);
}

process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(143);
});

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
