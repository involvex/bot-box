import {
  assertAgentId,
  assertWorkspaceRelative,
  type BotBoxEvent,
} from "@botbox/protocol";
import { publicFileError, writeWorkspaceBytes } from "./files.ts";

export type SkillInstallMessage = {
  kind?: string;
  agentId?: string;
  slug?: string;
  files?: Array<{ path?: string; content?: string }>;
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function skillInstallPaths(
  slug: string,
  files: Array<{ path: string; content: string }>,
): string[] {
  if (!SLUG.test(slug)) throw new Error("invalid skill slug");
  return files.map((file) => {
    const rel = assertWorkspaceRelative(file.path);
    return assertWorkspaceRelative(`.opencode/skills/${slug}/${rel}`);
  });
}

export function installSkillFiles(
  root: string,
  agentId: string,
  slug: string,
  files: Array<{ path: string; content: string }>,
): string[] {
  const id = assertAgentId(agentId);
  if (!Array.isArray(files) || files.length === 0) throw new Error("no skill files");
  if (files.length > 32) throw new Error("too many skill files");
  const paths = skillInstallPaths(slug, files);
  const encoder = new TextEncoder();
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const bytes = encoder.encode(file.content);
    writeWorkspaceBytes(root, id, paths[i]!, bytes);
  }
  return paths;
}

export function handleSkillInstall(
  root: string,
  msg: SkillInstallMessage,
  send: (event: BotBoxEvent) => void,
): boolean {
  if (msg.kind !== "skill_install") return false;
  try {
    const agentId = assertAgentId(msg.agentId ?? "");
    const slug = String(msg.slug ?? "");
    const files = (msg.files ?? [])
      .filter(
        (file): file is { path: string; content: string } =>
          typeof file?.path === "string" && typeof file?.content === "string",
      )
      .map((file) => ({ path: file.path, content: file.content }));
    const paths = installSkillFiles(root, agentId, slug, files);
    send({
      type: "workspace",
      agentId,
      path: paths[0] ?? `.opencode/skills/${slug}`,
      label: `skill:${slug}`,
    });
  } catch (err) {
    send({
      type: "error",
      agentId: typeof msg.agentId === "string" ? msg.agentId : undefined,
      code: "skill_install_failed",
      message: publicSkillError(err),
    });
  }
  return true;
}

function publicSkillError(err: unknown): string {
  const message = err instanceof Error ? err.message : "skill install failed";
  const allowed = new Set([
    "invalid agent id",
    "invalid skill slug",
    "invalid file name",
    "no skill files",
    "too many skill files",
    "file too large",
    "path escapes workspace",
  ]);
  if (allowed.has(message)) return message;
  return publicFileError(err);
}
