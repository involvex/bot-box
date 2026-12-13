import { describe, expect, test } from "bun:test";
import { assertTeamId, isTeam, teamIdFromLabel } from "../src/index.ts";

describe("team id helpers", () => {
  test("accepts global and slug ids", () => {
    expect(assertTeamId("global")).toBe("global");
    expect(assertTeamId("team-ops")).toBe("team-ops");
  });

  test("rejects empty or unsafe ids", () => {
    expect(() => assertTeamId("")).toThrow();
    expect(() => assertTeamId("../x")).toThrow();
  });

  test("derives id from label", () => {
    expect(teamIdFromLabel("Ops desk")).toBe("team-ops-desk");
    expect(teamIdFromLabel("global")).toBe("global");
  });

  test("isTeam checks shape", () => {
    expect(
      isTeam({
        id: "global",
        label: "Global",
        joinToken: "",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(isTeam({ id: "x", label: "x" })).toBe(false);
  });
});
