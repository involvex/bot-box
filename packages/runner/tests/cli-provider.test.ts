import { describe, expect, test } from "bun:test";
import type { BotBoxEvent } from "@botbox/protocol";
import { streamCliProcess } from "../src/cli-provider.ts";

describe("streamCliProcess", () => {
  test("errors when BOTBOX_CLI_PROVIDER is unset", async () => {
    const events: BotBoxEvent[] = [];
    const prev = process.env.BOTBOX_CLI_PROVIDER;
    delete process.env.BOTBOX_CLI_PROVIDER;
    try {
      await streamCliProcess({
        messages: [{ role: "user", content: "hi" }],
        sessionId: "ses_1",
        agentId: "agent_1",
        onEvent: (event) => {
          events.push(event);
        },
      });
    } finally {
      if (prev === undefined) delete process.env.BOTBOX_CLI_PROVIDER;
      else process.env.BOTBOX_CLI_PROVIDER = prev;
    }
    expect(events[0]).toMatchObject({ type: "error", code: "cli_provider_unset" });
  });

  test("emits delta and done from successful spawn", async () => {
    const events: BotBoxEvent[] = [];
    await streamCliProcess({
      command: "fake-cli",
      messages: [{ role: "user", content: "hi" }],
      sessionId: "ses_1",
      agentId: "agent_1",
      onEvent: (event) => {
        events.push(event);
      },
      spawn: (() => {
        const stdout = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("hello from cli"));
            controller.close();
          },
        });
        const stderr = new ReadableStream({
          start(controller) {
            controller.close();
          },
        });
        return {
          stdin: {
            write() {},
            end() {},
          },
          stdout,
          stderr,
          exited: Promise.resolve(0),
        };
      }) as unknown as typeof Bun.spawn,
    });
    expect(events.map((e) => e.type)).toEqual(["delta", "done"]);
    expect(events[0]).toMatchObject({ type: "delta", text: "hello from cli" });
  });
});
