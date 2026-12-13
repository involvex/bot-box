import {
  assertAgentId,
  assertWorkspaceRelative,
  type BotBoxEvent,
} from "@botbox/protocol";
import { publicFileError, writeWorkspaceBytes } from "./files.ts";

export type PluginInstallMessage = {
  kind?: string;
  agentId?: string;
  slug?: string;
  files?: Array<{ path?: string; content?: string }>;
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function pluginInstallPaths(
  slug: string,
  files: Array<{ path: string; content: string }>,
): string[] {
  if (!SLUG.test(slug)) throw new Error("invalid plugin slug");
  return files.map((file) => {
    const rel = assertWorkspaceRelative(file.path);
    return assertWorkspaceRelative(`.opencode/plugins/${slug}/${rel}`);
  });
}

export function installPluginFiles(
  root: string,
  agentId: string,
  slug: string,
  files: Array<{ path: string; content: string }>,
): string[] {
  const id = assertAgentId(agentId);
  if (!Array.isArray(files) || files.length === 0) throw new Error("no plugin files");
  if (files.length > 32) throw new Error("too many plugin files");
  const paths = pluginInstallPaths(slug, files);
  const encoder = new TextEncoder();
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const bytes = encoder.encode(file.content);
    writeWorkspaceBytes(root, id, paths[i]!, bytes);
  }
  return paths;
}

export function handlePluginInstall(
  root: string,
  msg: PluginInstallMessage,
  send: (event: BotBoxEvent) => void,
): boolean {
  if (msg.kind !== "plugin_install") return false;
  try {
    const agentId = assertAgentId(msg.agentId ?? "");
    const slug = String(msg.slug ?? "");
    const files = (msg.files ?? [])
      .filter(
        (file): file is { path: string; content: string } =>
          typeof file?.path === "string" && typeof file?.content === "string",
      )
      .map((file) => ({ path: file.path, content: file.content }));
    const paths = installPluginFiles(root, agentId, slug, files);
    send({
      type: "workspace",
      agentId,
      path: paths[0] ?? `.opencode/plugins/${slug}`,
      label: `plugin:${slug}`,
    });
  } catch (err) {
    send({
      type: "error",
      agentId: typeof msg.agentId === "string" ? msg.agentId : undefined,
      code: "plugin_install_failed",
      message: publicPluginError(err),
    });
  }
  return true;
}

function publicPluginError(err: unknown): string {
  const message = err instanceof Error ? err.message : "plugin install failed";
  const allowed = new Set([
    "invalid agent id",
    "invalid plugin slug",
    "invalid file name",
    "no plugin files",
    "too many plugin files",
    "file too large",
    "path escapes workspace",
  ]);
  if (allowed.has(message)) return message;
  return publicFileError(err);
}
