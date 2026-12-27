#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BotBoxEvent, ChatMessage } from "@botbox/protocol";
import { AcpAskQueue, streamAcpProcess } from "./acp.ts";
import { streamCliProcess } from "./cli-provider.ts";
import { streamLocalCompatible, TaskQueue, workspaceForAgent } from "./executor.ts";
import { FileIngress, handleFileCommand, handleFileRpc } from "./files.ts";
import { OpenCodeAskQueue, streamOpenCodeWorkspace } from "./opencode-agent.ts";
import { handlePluginInstall } from "./plugins.ts";
import { handleSkillInstall } from "./skills.ts";

type RunnerConfig = {
  workerUrl: string;
  token: string;
  teamId: string;
  runnerId: string;
  workspaceRoot: string;
  localBaseUrl: string;
  localApiKey?: string;
  cliProvider?: string;
  acpProvider?: string;
  approvalMode: "ask" | "allow";
};

function loadConfig(): RunnerConfig {
  return {
    workerUrl: process.env.BOTBOX_WORKER_URL ?? "http://127.0.0.1:8787",
    token: process.env.BOTBOX_RUNNER_TOKEN ?? "",
    teamId: process.env.BOTBOX_TEAM_ID ?? "global",
    runnerId: process.env.BOTBOX_RUNNER_ID ?? "runner_default",
    workspaceRoot: process.env.BOTBOX_WORKSPACE_ROOT ?? join(process.cwd(), ".botbox-workspaces"),
    localBaseUrl: process.env.BOTBOX_LOCAL_BASE_URL ?? "http://127.0.0.1:4096/v1",
    localApiKey: process.env.OPENCODE_SERVER_PASSWORD,
    cliProvider: process.env.BOTBOX_CLI_PROVIDER,
    acpProvider: process.env.BOTBOX_ACP_PROVIDER,
    approvalMode: process.env.BOTBOX_APPROVAL === "allow" ? "allow" : "ask",
  };
}

function wsUrl(httpUrl: string, teamId: string): string {
  const u = new URL(httpUrl);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = "/v1/runner/ws";
  u.searchParams.set("team", teamId);
  return u.toString();
}

async function main() {
  const config = loadConfig();
  mkdirSync(config.workspaceRoot, { recursive: true });
  const queue = new TaskQueue(config.approvalMode);

  console.log(`[botbox-runner] workspace root: ${config.workspaceRoot}`);
  console.log(`[botbox-runner] team: ${config.teamId}`);
  console.log(`[botbox-runner] connecting to ${config.workerUrl}`);
  console.log(`[botbox-runner] approval mode: ${config.approvalMode}`);

  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      await connectOnce(config, queue);
      attempt = 0;
    } catch (err) {
      const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
      console.error(
        `[botbox-runner] disconnected: ${err instanceof Error ? err.message : err}; retry in ${delay}ms`,
      );
      await Bun.sleep(delay);
    }
  }
}

async function connectOnce(config: RunnerConfig, queue: TaskQueue) {
  const ingress = new FileIngress();
  const openCodeSessions = new Map<string, string>();
  const askQueue = new OpenCodeAskQueue();
  const acpAskQueue = new AcpAskQueue();
  const headers: Record<string, string> = {
    "x-botbox-runner-id": config.runnerId,
  };
  if (config.token) {
    headers.authorization = `Bearer ${config.token}`;
  }
  // Bun accepts `{ headers }` on the WebSocket constructor; DOM lib types only allow protocols.
  const ws = new WebSocket(wsUrl(config.workerUrl, config.teamId), {
    headers,
  } as unknown as string[]);

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", (ev) => reject(ev), { once: true });
  });

  console.log(`[botbox-runner] connected to team ${config.teamId}`);
  ws.send(
    JSON.stringify({
      type: "runner_status",
      runnerId: config.runnerId,
      status: "connected",
      detail: "ready",
    } satisfies BotBoxEvent),
  );

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("close", () => resolve());
    ws.addEventListener("error", (ev) => reject(ev));
    ws.addEventListener("message", async (ev) => {
      let msg: {
        kind?: string;
        requestId?: string;
        sessionId?: string;
        agentId?: string;
        model?: string;
        baseUrl?: string;
        secretName?: string;
        messages?: ChatMessage[];
        taskId?: string;
        action?: string;
        detail?: string;
        fileId?: string;
        name?: string;
        prefix?: string;
        owner?: string;
        index?: number;
        dataBase64?: string;
        text?: string;
        last?: boolean;
        encoding?: string;
        presetId?: string;
        driver?: string;
        slug?: string;
        files?: Array<{ path?: string; content?: string }>;
      };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      const send = (event: BotBoxEvent) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
      };

      const rpc = handleFileRpc(config.workspaceRoot, msg);
      if (rpc && typeof msg.requestId === "string" && msg.requestId.trim()) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "rpc_result", requestId: msg.requestId, ...rpc }));
        }
        return;
      }

      if (handlePluginInstall(config.workspaceRoot, msg, send)) return;
      if (handleSkillInstall(config.workspaceRoot, msg, send)) return;
      if (await handleFileCommand(config.workspaceRoot, ingress, msg, send)) return;

      if (msg.kind === "chat_stream") {
        const agentId = msg.agentId ?? "agent_1";
        const path = workspaceForAgent(config.workspaceRoot, agentId);
        mkdirSync(path, { recursive: true });
        send({
          type: "workspace",
          agentId,
          path,
          label: agentId,
        });
        const baseUrl = msg.baseUrl || config.localBaseUrl;
        const useOpenCode =
          msg.driver === "opencode-workspace" ||
          (msg.driver == null && msg.presetId === "opencode-local");
        const useCliProcess =
          msg.driver === "cli-process" || (msg.driver == null && msg.presetId === "cli-local");
        const useAcp = msg.driver === "acp" || (msg.driver == null && msg.presetId === "acp-local");
        if (useOpenCode) {
          await streamOpenCodeWorkspace({
            baseUrl,
            password: config.localApiKey,
            directory: path,
            messages: msg.messages ?? [],
            sessionId: msg.sessionId ?? "ses_local",
            agentId,
            sessions: openCodeSessions,
            approvalMode: config.approvalMode,
            askQueue,
            onEvent: send,
          });
          return;
        }
        if (useCliProcess) {
          await streamCliProcess({
            command: config.cliProvider,
            messages: msg.messages ?? [],
            model: msg.model || "",
            sessionId: msg.sessionId ?? "ses_local",
            agentId,
            onEvent: send,
          });
          return;
        }
        if (useAcp) {
          await streamAcpProcess({
            command: config.acpProvider,
            cwd: path,
            messages: msg.messages ?? [],
            sessionId: msg.sessionId ?? "ses_local",
            agentId,
            approvalMode: config.approvalMode,
            askQueue: acpAskQueue,
            onEvent: send,
          });
          return;
        }
        await streamLocalCompatible({
          baseUrl,
          apiKey: config.localApiKey,
          model: msg.model || "",
          messages: msg.messages ?? [],
          sessionId: msg.sessionId ?? "ses_local",
          agentId,
          onEvent: send,
        });
        return;
      }

      if (msg.kind === "queue_enqueue") {
        const taskId = msg.taskId ?? `task_${crypto.randomUUID().slice(0, 8)}`;
        send(queue.enqueue(taskId, msg.agentId ?? "agent_1", msg.detail ?? ""));
        return;
      }

      if (msg.kind === "queue_approve" && msg.taskId) {
        const acpAsked = acpAskQueue.resolve(msg.taskId, "once");
        if (acpAsked) {
          send(acpAsked);
          return;
        }
        const asked = await askQueue.resolve(msg.taskId, "once");
        if (asked) {
          send(asked);
          return;
        }
        const event = queue.approve(msg.taskId);
        if (event) send(event);
        return;
      }

      if (msg.kind === "queue_reject" && msg.taskId) {
        const acpAsked = acpAskQueue.resolve(msg.taskId, "reject");
        if (acpAsked) {
          send(acpAsked);
          return;
        }
        const asked = await askQueue.resolve(msg.taskId, "reject");
        if (asked) {
          send(asked);
          return;
        }
        const event = queue.reject(msg.taskId);
        if (event) send(event);
      }
    });
  });
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
