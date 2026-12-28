#!/usr/bin/env bun
import { parseArgs } from "./args.ts";
import { CliHttpError, type FetchLike } from "./client.ts";
import { dispatch, USAGE } from "./commands.ts";

export async function runCli(
  argv: string[],
  opts?: {
    env?: NodeJS.ProcessEnv;
    fetch?: FetchLike;
    stdout?: (line: string) => void;
    stderr?: (line: string) => void;
  },
): Promise<number> {
  const env = opts?.env ?? process.env;
  const stdout = opts?.stdout ?? ((line: string) => console.log(line));
  const stderr = opts?.stderr ?? ((line: string) => console.error(line));
  let workerUrl = (env.BOTBOX_WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, "");
  try {
    const parsed = parseArgs(argv, env);
    workerUrl = parsed.flags.workerUrl;
    return await dispatch(
      parsed,
      {
        workerUrl: parsed.flags.workerUrl,
        fetch: opts?.fetch ?? fetch,
        operatorToken: parsed.flags.token || undefined,
      },
      {
        out: (value) => stdout(typeof value === "string" ? value : String(value)),
        err: (message) => stderr(message),
      },
    );
  } catch (err) {
    if (err instanceof CliHttpError) {
      stderr(JSON.stringify({ error: err.message, status: err.status, body: err.body }, null, 2));
      return 1;
    }
    const message = err instanceof Error ? err.message : String(err);
    if (isWorkerUnreachable(message)) {
      stderr(
        `Worker unreachable at ${workerUrl}. Start it with bun run --filter @botbox/worker dev`,
      );
      return 1;
    }
    stderr(message);
    return 1;
  }
}

if (import.meta.main) {
  runCli(Bun.argv.slice(2)).then((code) => {
    if (code !== 0) process.exit(code);
  });
}

function isWorkerUnreachable(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("econnrefused") ||
    lower.includes("unable to connect") ||
    lower.includes("connection refused") ||
    lower.includes("fetch failed")
  );
}

export { USAGE };
