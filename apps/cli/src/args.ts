/** Shared flag parsing for the botbox operator CLI. */

export type GlobalFlags = {
  json: boolean;
  team: string;
  workerUrl: string;
  help: boolean;
  token: string;
};

export type ParsedArgs = {
  flags: GlobalFlags;
  /** Positional tokens after global flags (command + args). */
  positionals: string[];
  /** Remaining `--key value` / `--key=value` pairs after the command verb. */
  options: Record<string, string | boolean>;
};

const GLOBAL_BOOL = new Set(["json", "help", "h"]);
const OPTION_BOOL = new Set(["json", "help", "h", "sync", "workspace", "base64"]);

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ParsedArgs {
  const flags: GlobalFlags = {
    json: false,
    team: env.BOTBOX_TEAM_ID?.trim() || "global",
    workerUrl: (env.BOTBOX_WORKER_URL ?? "http://127.0.0.1:8787").replace(/\/$/, ""),
    help: false,
    token: env.BOTBOX_OPERATOR_TOKEN?.trim() ?? "",
  };
  const positionals: string[] = [];
  const options: Record<string, string | boolean> = {};
  let i = 0;
  let sawCommand = false;

  while (i < argv.length) {
    const token = argv[i]!;
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      sawCommand = true;
      i += 1;
      continue;
    }

    const eq = token.indexOf("=");
    const key = (eq === -1 ? token.slice(2) : token.slice(2, eq)).toLowerCase();
    const inline = eq === -1 ? undefined : token.slice(eq + 1);

    if (!sawCommand && GLOBAL_BOOL.has(key)) {
      if (key === "json") flags.json = true;
      else flags.help = true;
      i += 1;
      continue;
    }

    if (
      !sawCommand &&
      (key === "team" || key === "worker-url" || key === "url" || key === "token")
    ) {
      const value = inline ?? argv[i + 1];
      if (!value || value.startsWith("-")) throw new Error(`missing value for --${key}`);
      if (inline === undefined) i += 1;
      if (key === "team") flags.team = value;
      else if (key === "token") flags.token = value;
      else flags.workerUrl = value.replace(/\/$/, "");
      i += 1;
      continue;
    }

    if (OPTION_BOOL.has(key) && inline === undefined) {
      options[key] = true;
      if (key === "json") flags.json = true;
      i += 1;
      continue;
    }

    const value = inline ?? argv[i + 1];
    if (value === undefined || (inline === undefined && value.startsWith("-"))) {
      throw new Error(`missing value for --${key}`);
    }
    if (inline === undefined) i += 1;
    options[key] = value;
    i += 1;
  }

  return { flags, positionals, options };
}

export function optString(
  options: Record<string, string | boolean>,
  key: string,
): string | undefined {
  const value = options[key];
  return typeof value === "string" ? value : undefined;
}

export function optBool(options: Record<string, string | boolean>, key: string): boolean {
  const value = options[key];
  if (value === true) return true;
  if (typeof value === "string") return value === "1" || value.toLowerCase() === "true";
  return false;
}
