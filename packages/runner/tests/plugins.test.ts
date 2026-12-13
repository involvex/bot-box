import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotBoxEvent } from "@botbox/protocol";
import { handlePluginInstall, installPluginFiles, pluginInstallPaths } from "../src/plugins.ts";

describe("plugin install paths", () => {
  test("nests files under .opencode/plugins/<slug>", () => {
    expect(pluginInstallPaths("cite-short", [{ path: "index.ts", content: "x" }])).toEqual([
      ".opencode/plugins/cite-short/index.ts",
    ]);
  });

  test("rejects path escape in file path", () => {
    expect(() => pluginInstallPaths("cite-short", [{ path: "../evil.ts", content: "x" }])).toThrow(
      "invalid file name",
    );
  });
});

describe("installPluginFiles", () => {
  test("writes files into the agent workspace", () => {
    const root = mkdtempSync(join(tmpdir(), "botbox-plugin-"));
    try {
      const paths = installPluginFiles(root, "agent_1", "cite-short", [
        { path: "index.ts", content: "export default 1\n" },
        { path: "README.md", content: "# cite\n" },
      ]);
      expect(paths).toEqual([
        ".opencode/plugins/cite-short/index.ts",
        ".opencode/plugins/cite-short/README.md",
      ]);
      expect(
        readFileSync(
          join(root, "agent_1", ".opencode", "plugins", "cite-short", "index.ts"),
          "utf8",
        ),
      ).toBe("export default 1\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("handlePluginInstall", () => {
  test("emits workspace on success and error on bad slug", () => {
    const root = mkdtempSync(join(tmpdir(), "botbox-plugin-"));
    const events: BotBoxEvent[] = [];
    try {
      expect(
        handlePluginInstall(
          root,
          {
            kind: "plugin_install",
            agentId: "agent_1",
            slug: "cite-short",
            files: [{ path: "index.ts", content: "ok" }],
          },
          (event) => events.push(event),
        ),
      ).toBe(true);
      expect(events[0]?.type).toBe("workspace");

      events.length = 0;
      handlePluginInstall(
        root,
        {
          kind: "plugin_install",
          agentId: "agent_1",
          slug: "Bad_Slug",
          files: [{ path: "index.ts", content: "ok" }],
        },
        (event) => events.push(event),
      );
      expect(events[0]).toMatchObject({
        type: "error",
        code: "plugin_install_failed",
        message: "invalid plugin slug",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
