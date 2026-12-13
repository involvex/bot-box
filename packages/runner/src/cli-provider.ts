import type { BotBoxEvent, ChatMessage } from "@botbox/protocol";

export type CliProviderInput = {
  messages: ChatMessage[];
  model?: string;
  sessionId: string;
  agentId: string;
};

/**
 * Spawn a local CLI provider. The executable path comes from `BOTBOX_CLI_PROVIDER`
 * (never a secret value on argv beyond the path). Stdin is one JSON document;
 * stdout text becomes a single assistant delta.
 */
export async function streamCliProcess(opts: {
  command?: string;
  messages: ChatMessage[];
  model?: string;
  sessionId: string;
  agentId: string;
  onEvent: (event: BotBoxEvent) => void | Promise<void>;
  spawn?: typeof Bun.spawn;
}): Promise<void> {
  const command = opts.command?.trim() || process.env.BOTBOX_CLI_PROVIDER?.trim() || "";
  if (!command) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "cli_provider_unset",
      message: "set BOTBOX_CLI_PROVIDER to an executable that reads JSON on stdin",
    });
    return;
  }

  const payload: CliProviderInput = {
    messages: opts.messages,
    model: opts.model,
    sessionId: opts.sessionId,
    agentId: opts.agentId,
  };

  const spawn = opts.spawn ?? Bun.spawn;
  try {
    const proc = spawn([command], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    proc.stdin.write(JSON.stringify(payload));
    proc.stdin.end();
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      await opts.onEvent({
        type: "error",
        sessionId: opts.sessionId,
        agentId: opts.agentId,
        code: "cli_provider_failed",
        message: (stderr || stdout || `exit ${exitCode}`).trim().slice(0, 500),
      });
      return;
    }
    const text = stdout.trimEnd();
    if (text) {
      await opts.onEvent({
        type: "delta",
        sessionId: opts.sessionId,
        agentId: opts.agentId,
        text,
      });
    }
    await opts.onEvent({
      type: "done",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      finishReason: "stop",
    });
  } catch (err) {
    await opts.onEvent({
      type: "error",
      sessionId: opts.sessionId,
      agentId: opts.agentId,
      code: "cli_provider_failed",
      message: err instanceof Error ? err.message : "cli provider failed",
    });
  }
}
