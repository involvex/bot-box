import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotBoxEvent } from "@botbox/protocol";
import { handleSkillInstall, installSkillFiles, skillInstallPaths } from "../src/skills.ts";

describe("skill install paths", () => {
  test("nests files under .opencode/skills/<slug>", () => {
    expect(skillInstallPaths("workspace-notes", [{ path: "SKILL.md", content: "x" }])).toEqual([
      ".opencode/skills/workspace-notes/SKILL.md",
    ]);
  });

  test("rejects path escape in file path", () => {
    expect(() =>
      skillInstallPaths("workspace-notes", [{ path: "../evil.md", content: "x" }]),
    ).toThrow("invalid file name");
  });
});

describe("installSkillFiles", () => {
  test("writes files into the agent workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "botbox-skill-"));
    try {
      const paths = installSkillFiles(root, "agent_1", "workspace-notes", [
        { path: "SKILL.md", content: "# notes\n" },
        { path: "references/policy.md", content: "keep short\n" },
      ]);
      expect(paths).toEqual([
        ".opencode/skills/workspace-notes/SKILL.md",
        ".opencode/skills/workspace-notes/references/policy.md",
      ]);
      expect(
        readFileSync(
          join(root, "agent_1", ".opencode", "skills", "workspace-notes", "SKILL.md"),
          "utf8",
        ),
      ).toBe("# notes\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("handleSkillInstall", () => {
  test("emits workspace on success and error on bad slug", () => {
    const root = mkdtempSync(join(tmpdir(), "botbox-skill-"));
    const events: BotBoxEvent[] = [];
    try {
      expect(
        handleSkillInstall(
          root,
          {
            kind: "skill_install",
            agentId: "agent_1",
            slug: "workspace-notes",
            files: [{ path: "SKILL.md", content: "ok" }],
          },
          (event) => events.push(event),
        ),
      ).toBe(true);
      expect(events[0]?.type).toBe("workspace");

      events.length = 0;
      handleSkillInstall(
        root,
        {
          kind: "skill_install",
          agentId: "agent_1",
          slug: "Bad_Slug",
          files: [{ path: "SKILL.md", content: "ok" }],
        },
        (event) => events.push(event),
      );
      expect(events[0]).toMatchObject({
        type: "error",
        code: "skill_install_failed",
        message: "invalid skill slug",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
