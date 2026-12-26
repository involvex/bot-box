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
  try {
    const parsed = parseArgs(argv, env);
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
    stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) {
  runCli(Bun.argv.slice(2)).then((code) => {
    if (code !== 0) process.exit(code);
  });
}

export { USAGE };
