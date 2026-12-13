#!/usr/bin/env bun
/**
 * Local hybrid smoke: start worker + runner, assert /v1/health and a connected
 * runner on the default team, then tear down.
 *
 * Env:
 *   BOTBOX_SMOKE_PORT — worker port (default 18787, avoids colliding with 8787)
 *   BOTBOX_SMOKE_TIMEOUT_MS — overall deadline (default 90000)
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PORT = Number(process.env.BOTBOX_SMOKE_PORT ?? "18787");
const WORKER_URL = `http://127.0.0.1:${PORT}`;
const TEAM_ID = process.env.BOTBOX_TEAM_ID ?? "global";
const TIMEOUT_MS = Number(process.env.BOTBOX_SMOKE_TIMEOUT_MS ?? "90000");
const POLL_MS = 500;

type Child = {
  label: string;
  proc: ReturnType<typeof Bun.spawn>;
};

const children: Child[] = [];
let workspaceRoot = "";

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
  if (workspaceRoot) {
    try {
      rmSync(workspaceRoot, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    workspaceRoot = "";
  }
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

async function fetchJson<T>(path: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${WORKER_URL}${path}`);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function main() {
  const deadline = Date.now() + TIMEOUT_MS;
  workspaceRoot = mkdtempSync(join(tmpdir(), "botbox-smoke-"));

  log(`worker ${WORKER_URL}; team ${TEAM_ID}; timeout ${TIMEOUT_MS}ms`);

  spawnLogged(
    "worker",
    ["bun", "x", "wrangler", "dev", "--ip", "127.0.0.1", "--port", String(PORT)],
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

  spawnLogged("runner", ["bun", "run", "./src/cli.ts"], {
    cwd: join(ROOT, "packages", "runner"),
    env: {
      BOTBOX_WORKER_URL: WORKER_URL,
      BOTBOX_TEAM_ID: TEAM_ID,
      BOTBOX_RUNNER_TOKEN: "",
      BOTBOX_RUNNER_ID: "runner_smoke",
      BOTBOX_WORKSPACE_ROOT: workspaceRoot,
      BOTBOX_APPROVAL: "allow",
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

  log(
    `ok — health + runner connected (runnerId=${team.runnerId ?? "?"}, status=${team.runnerStatus})`,
  );
  cleanup();
  process.exit(0);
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
