import { describe, expect, test } from "bun:test";
import {
  isCreateAgentRequest,
  isUpdateAgentRequest,
  isAgentWorkspacePath,
} from "../src/agents.ts";

describe("agent request guards", () => {
  test("accepts a create body with profile id", () => {
    expect(
      isCreateAgentRequest({
        label: "Research",
        providerProfileId: "profile_openai",
      }),
    ).toBe(true);
  });

  test("rejects blank label and unknown shape", () => {
    expect(isCreateAgentRequest({ label: "  ", providerProfileId: "profile_openai" })).toBe(
      false,
    );
    expect(isCreateAgentRequest({ label: "A", providerProfileId: "" })).toBe(false);
  });

  test("allows home workspace paths and rejects ..", () => {
    expect(isAgentWorkspacePath("~/BotBox/Agents/agent_1")).toBe(true);
    expect(isAgentWorkspacePath("Agents/../secret")).toBe(false);
  });

  test("update requires at least one field", () => {
    expect(isUpdateAgentRequest({})).toBe(false);
    expect(isUpdateAgentRequest({ label: "Renamed" })).toBe(true);
  });
});
