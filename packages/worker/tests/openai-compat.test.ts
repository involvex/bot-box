import { describe, expect, test } from "bun:test";
import { parseOpenAiSseChunk } from "../src/openai-compat.ts";

describe("parseOpenAiSseChunk", () => {
  test("maps content delta", () => {
    const events = parseOpenAiSseChunk(
      JSON.stringify({ choices: [{ delta: { content: "Hi" } }] }),
      { sessionId: "s1", agentId: "a1" },
    );
    expect(events).toEqual([
      { type: "delta", sessionId: "s1", agentId: "a1", text: "Hi" },
    ]);
  });

  test("maps [DONE]", () => {
    const events = parseOpenAiSseChunk("[DONE]", { sessionId: "s1", agentId: "a1" });
    expect(events[0]?.type).toBe("done");
  });
});
