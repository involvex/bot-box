import { readFileSync } from "node:fs";
import { encodeFileTransfer } from "@botbox/protocol";
import { optString, type GlobalFlags, type ParsedArgs } from "./args.ts";
import { api, readSseJson, type HttpClient } from "./client.ts";

export type Printer = {
  out: (value: unknown) => void;
  err: (message: string) => void;
};

export const USAGE = `botbox — operator CLI for the Bot-Box worker

Usage:
  botbox [--json] [--team <id>] [--token <token>] [--worker-url <url>] <command> ...

Commands:
  health
  providers
  agents
  pair
  pair-complete <code>
  runner-status
  teams list|create|get <id>|rotate <id>|delete <id>
  files list [--agent ID] [--prefix PATH]|cat [--base64]|put [--data|--file] [--sync]|pull|rm|mkdir
  market list|get <id>|install <id>|submit|submissions|approve <id>|reject <id>
  queue list [--status pending]|create|approve <taskId>|reject <taskId>
  chat --agent <id> --provider <profileId> --message <text>
  msg --from <id> --to <id> --body <text>

Env: BOTBOX_WORKER_URL, BOTBOX_TEAM_ID, BOTBOX_OPERATOR_TOKEN
`;

function print(flags: GlobalFlags, printer: Printer, value: unknown) {
  if (flags.json) {
    printer.out(JSON.stringify(value, null, 2));
    return;
  }
  if (typeof value === "string") {
    printer.out(value);
    return;
  }
  printer.out(JSON.stringify(value, null, 2));
}

function requireOpt(options: Record<string, string | boolean>, key: string, label: string): string {
  const value = optString(options, key);
  if (!value) throw new Error(`missing --${label}`);
  return value;
}

export async function dispatch(
  parsed: ParsedArgs,
  client: HttpClient,
  printer: Printer,
): Promise<number> {
  const { flags, positionals, options } = parsed;
  if (flags.help || positionals.length === 0) {
    printer.out(USAGE);
    return flags.help || positionals.length === 0 ? 0 : 2;
  }

  const [cmd, sub, ...rest] = positionals;
  const teamBody = { teamId: flags.team };

  switch (cmd) {
    case "help":
      printer.out(USAGE);
      return 0;
    case "health": {
      const { data } = await api(client, "GET", "/v1/health");
      print(flags, printer, data);
      return 0;
    }
    case "providers": {
      const { data } = await api(client, "GET", "/v1/providers");
      print(flags, printer, data);
      return 0;
    }
    case "agents": {
      const { data } = await api(client, "GET", "/v1/agents");
      print(flags, printer, data);
      return 0;
    }
    case "pair": {
      const { data } = await api(client, "POST", "/v1/pair");
      print(flags, printer, data);
      return 0;
    }
    case "pair-complete": {
      const code = sub ?? optString(options, "code");
      if (!code) {
        printer.err("usage: botbox pair-complete <code>");
        return 2;
      }
      const { data } = await api(client, "POST", "/v1/pair/complete", { code });
      print(flags, printer, data);
      return 0;
    }
    case "runner-status": {
      const { data: health } = await api<{ ok?: boolean; env?: string }>(
        client,
        "GET",
        "/v1/health",
      );
      const { data: team } = await api(
        client,
        "GET",
        `/v1/teams/${encodeURIComponent(flags.team)}`,
      );
      print(flags, printer, { worker: health, team });
      return 0;
    }
    case "teams":
      return await teamsCommand(sub, rest, options, flags, client, printer);
    case "files":
      return await filesCommand(sub, options, flags, client, printer, teamBody);
    case "market":
      return await marketCommand(sub, rest, options, flags, client, printer, teamBody);
    case "queue":
      return await queueCommand(sub, rest, options, flags, client, printer, teamBody);
    case "chat":
      return await chatCommand(options, flags, client, printer);
    case "msg": {
      const fromAgentId = requireOpt(options, "from", "from");
      const toAgentId = requireOpt(options, "to", "to");
      const body = requireOpt(options, "body", "body");
      const { data } = await api(client, "POST", "/v1/messages", {
        fromAgentId,
        toAgentId,
        body,
        ...teamBody,
      });
      print(flags, printer, data);
      return 0;
    }
    default:
      printer.err(`unknown command: ${cmd}`);
      printer.out(USAGE);
      return 2;
  }
}

async function teamsCommand(
  sub: string | undefined,
  rest: string[],
  options: Record<string, string | boolean>,
  flags: GlobalFlags,
  client: HttpClient,
  printer: Printer,
): Promise<number> {
  switch (sub) {
    case "list": {
      const { data } = await api(client, "GET", "/v1/teams");
      print(flags, printer, data);
      return 0;
    }
    case "create": {
      const label = optString(options, "label") ?? rest[0];
      if (!label) {
        printer.err("usage: botbox teams create --label <name> [--id <id>]");
        return 2;
      }
      const id = optString(options, "id");
      const { data } = await api(client, "POST", "/v1/teams", id ? { label, id } : { label });
      print(flags, printer, data);
      return 0;
    }
    case "get": {
      const id = rest[0] ?? optString(options, "id") ?? flags.team;
      const { data } = await api(client, "GET", `/v1/teams/${encodeURIComponent(id)}`);
      print(flags, printer, data);
      return 0;
    }
    case "rotate": {
      const id = rest[0] ?? optString(options, "id");
      if (!id) {
        printer.err("usage: botbox teams rotate <id>");
        return 2;
      }
      const { data } = await api(
        client,
        "POST",
        `/v1/teams/${encodeURIComponent(id)}/rotate-token`,
      );
      print(flags, printer, data);
      return 0;
    }
    case "delete": {
      const id = rest[0] ?? optString(options, "id");
      if (!id) {
        printer.err("usage: botbox teams delete <id>");
        return 2;
      }
      const { data } = await api(client, "DELETE", `/v1/teams/${encodeURIComponent(id)}`);
      print(flags, printer, data);
      return 0;
    }
    default:
      printer.err("usage: botbox teams list|create|get|rotate|delete");
      return 2;
  }
}

async function filesCommand(
  sub: string | undefined,
  options: Record<string, string | boolean>,
  flags: GlobalFlags,
  client: HttpClient,
  printer: Printer,
  teamBody: { teamId: string },
): Promise<number> {
  switch (sub) {
    case "list": {
      const agentId = optString(options, "agent");
      if (agentId) {
        const prefix = optString(options, "prefix") ?? "";
        const q = new URLSearchParams({
          agentId,
          teamId: flags.team,
        });
        if (prefix) q.set("prefix", prefix);
        const { data } = await api(client, "GET", `/v1/workspace/files?${q}`);
        print(flags, printer, data);
        return 0;
      }
      const { data } = await api(client, "GET", "/v1/files");
      print(flags, printer, data);
      return 0;
    }
    case "cat": {
      const agentId = requireOpt(options, "agent", "agent");
      const name = requireOpt(options, "name", "name");
      const q = new URLSearchParams({
        agentId,
        name,
        teamId: flags.team,
      });
      if (options.base64 === true) q.set("encoding", "base64");
      const { data } = await api(client, "GET", `/v1/workspace/files/content?${q}`);
      print(flags, printer, data);
      return 0;
    }
    case "put": {
      const agentId = requireOpt(options, "agent", "agent");
      const name = requireOpt(options, "name", "name");
      const filePath = optString(options, "file");
      const data = optString(options, "data");
      const sync = options.sync === true || options.workspace === true; // --sync / --workspace (bool)
      // Text --data (no --file) and --sync/--workspace use sync workspace RPC (≤512 KiB).
      if (sync || (data != null && !filePath)) {
        let payload: Record<string, unknown>;
        if (filePath) {
          payload = {
            agentId,
            name,
            dataBase64: Buffer.from(readFileSync(filePath)).toString("base64"),
            ...teamBody,
          };
        } else {
          payload = { agentId, name, text: data ?? "", ...teamBody };
        }
        const { data: body } = await api(client, "POST", "/v1/workspace/files", payload);
        print(flags, printer, body);
        return 0;
      }
      const bytes = filePath
        ? new Uint8Array(readFileSync(filePath))
        : new TextEncoder().encode(data ?? "");
      const transfer = await encodeFileTransfer({
        fileId: optString(options, "file-id") ?? `file_${crypto.randomUUID().slice(0, 8)}`,
        agentId,
        name,
        owner: agentId,
        bytes,
      });
      const { data: body } = await api(client, "POST", "/v1/files", {
        fileId: transfer.meta.fileId,
        agentId,
        name,
        chunks: transfer.chunks,
        ...teamBody,
      });
      print(flags, printer, body);
      return 0;
    }
    case "pull": {
      const agentId = requireOpt(options, "agent", "agent");
      const name = requireOpt(options, "name", "name");
      const { data } = await api(client, "POST", "/v1/files/pull", { agentId, name, ...teamBody });
      print(flags, printer, {
        ...((typeof data === "object" && data) || {}),
        hint: "bytes arrive as file_chunk events on /v1/sessions/ws for this team",
      });
      return 0;
    }
    case "rm": {
      const agentId = requireOpt(options, "agent", "agent");
      const name = requireOpt(options, "name", "name");
      const q = new URLSearchParams({
        agentId,
        name,
        teamId: flags.team,
      });
      const { data } = await api(client, "DELETE", `/v1/workspace/files?${q}`);
      print(flags, printer, data);
      return 0;
    }
    case "mkdir": {
      const agentId = requireOpt(options, "agent", "agent");
      const name = requireOpt(options, "name", "name");
      const { data } = await api(client, "POST", "/v1/workspace/mkdir", {
        agentId,
        name,
        ...teamBody,
      });
      print(flags, printer, data);
      return 0;
    }
    default:
      printer.err(
        "usage: botbox files list|cat|put|pull|rm|mkdir  (put --data/--file; --sync for workspace RPC; cat --base64)",
      );
      return 2;
  }
}

async function marketCommand(
  sub: string | undefined,
  rest: string[],
  options: Record<string, string | boolean>,
  flags: GlobalFlags,
  client: HttpClient,
  printer: Printer,
  teamBody: { teamId: string },
): Promise<number> {
  switch (sub) {
    case "list": {
      const { data } = await api(client, "GET", "/v1/marketplace/listings");
      print(flags, printer, data);
      return 0;
    }
    case "get": {
      const id = rest[0] ?? optString(options, "id");
      if (!id) {
        printer.err("usage: botbox market get <id>");
        return 2;
      }
      const { data } = await api(
        client,
        "GET",
        `/v1/marketplace/listings/${encodeURIComponent(id)}`,
      );
      print(flags, printer, data);
      return 0;
    }
    case "install": {
      const id = rest[0] ?? optString(options, "id");
      if (!id) {
        printer.err("usage: botbox market install <id> [--agent <agentId>]");
        return 2;
      }
      const agentId = optString(options, "agent");
      const { data } = await api(
        client,
        "POST",
        `/v1/marketplace/listings/${encodeURIComponent(id)}/install`,
        {
          agentId,
          ...teamBody,
        },
      );
      print(flags, printer, data);
      return 0;
    }
    case "submit": {
      const category = (optString(options, "category") ?? "agents") as
        "agents" | "plugins" | "skills";
      const slug = requireOpt(options, "slug", "slug");
      const title = requireOpt(options, "title", "title");
      const summary = requireOpt(options, "summary", "summary");
      const body: Record<string, unknown> = {
        slug,
        title,
        summary,
        category,
      };
      if (category === "agents") {
        body.instructions = requireOpt(options, "instructions", "instructions");
        body.defaultProviderProfileId = optString(options, "provider") ?? "default_openai";
      } else {
        const filePath = requireOpt(options, "file", "file");
        const dest =
          optString(options, "path") ?? (category === "skills" ? "SKILL.md" : "index.ts");
        body.files = [{ path: dest, content: readFileSync(filePath, "utf8") }];
      }
      const { data } = await api(client, "POST", "/v1/marketplace/submissions", body);
      print(flags, printer, data);
      return 0;
    }
    case "submissions": {
      const status = optString(options, "status") ?? "pending";
      const { data } = await api(
        client,
        "GET",
        `/v1/marketplace/submissions?status=${encodeURIComponent(status)}`,
      );
      print(flags, printer, data);
      return 0;
    }
    case "approve":
    case "reject": {
      const id = rest[0] ?? optString(options, "id");
      if (!id) {
        printer.err(`usage: botbox market ${sub} <id>`);
        return 2;
      }
      const { data } = await api(
        client,
        "POST",
        `/v1/marketplace/submissions/${encodeURIComponent(id)}/${sub}`,
      );
      print(flags, printer, data);
      return 0;
    }
    default:
      printer.err("usage: botbox market list|get|install|submit|submissions|approve|reject");
      return 2;
  }
}

async function queueCommand(
  sub: string | undefined,
  rest: string[],
  options: Record<string, string | boolean>,
  flags: GlobalFlags,
  client: HttpClient,
  printer: Printer,
  teamBody: { teamId: string },
): Promise<number> {
  switch (sub) {
    case "list": {
      const status = optString(options, "status");
      const params = new URLSearchParams({ teamId: flags.team });
      if (status) params.set("status", status);
      const { data } = await api(client, "GET", `/v1/queues?${params.toString()}`);
      print(flags, printer, data);
      return 0;
    }
    case "create": {
      const agentId = optString(options, "agent") ?? "agent_1";
      const detail = optString(options, "detail") ?? "";
      const { data } = await api(client, "POST", "/v1/queues", { agentId, detail, ...teamBody });
      print(flags, printer, data);
      return 0;
    }
    case "approve":
    case "reject": {
      const taskId = rest[0] ?? optString(options, "id");
      if (!taskId) {
        printer.err(`usage: botbox queue ${sub} <taskId>`);
        return 2;
      }
      const { data } = await api(
        client,
        "POST",
        `/v1/queues/${encodeURIComponent(taskId)}/${sub}`,
        teamBody,
      );
      print(flags, printer, data);
      return 0;
    }
    default:
      printer.err("usage: botbox queue list|create|approve|reject");
      return 2;
  }
}

async function chatCommand(
  options: Record<string, string | boolean>,
  flags: GlobalFlags,
  client: HttpClient,
  printer: Printer,
): Promise<number> {
  const agentId = requireOpt(options, "agent", "agent");
  const providerProfileId = requireOpt(options, "provider", "provider");
  const message = requireOpt(options, "message", "message");
  const sessionId = optString(options, "session") ?? `cli_${crypto.randomUUID().slice(0, 8)}`;
  const model = optString(options, "model");
  const events: unknown[] = [];
  await readSseJson(
    client,
    "/v1/chat/stream",
    {
      sessionId,
      agentId,
      providerProfileId,
      teamId: flags.team,
      model,
      messages: [{ role: "user", content: message }],
    },
    (event) => {
      events.push(event);
      if (!flags.json) {
        const row = event as { type?: string; text?: string; message?: string };
        if (row.type === "delta" && row.text) printer.out(row.text);
        else if (row.type === "error") printer.err(row.message ?? "error");
      }
    },
  );
  if (flags.json) print(flags, printer, { sessionId, events });
  return 0;
}
