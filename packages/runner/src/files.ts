import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  assertAgentId,
  assertFileId,
  assertWorkspaceRelative,
  bytesToBase64,
  decodeFileChunks,
  encodeFileTransfer,
  FILE_MAX_BYTES,
  type BotBoxEvent,
  type FileChunkEvent,
} from "@botbox/protocol";

/** Max bytes returned by file_read RPC for shell preview. */
export const FILE_PREVIEW_MAX_BYTES = 64 * 1024;

/** Sync file_write RPC cap (WS frame budget). Larger uploads use POST /v1/files chunks. */
export const FILE_WRITE_RPC_MAX_BYTES = 512 * 1024;

/** Sync file_read base64 cap so the RPC JSON stays under the 900 KiB WS frame budget. */
export const FILE_READ_RPC_MAX_BYTES = 512 * 1024;

export type WorkspaceEntry = {
  name: string;
  size: number;
  kind: "file" | "dir";
};

export type RunnerFileMessage = {
  kind?: string;
  requestId?: string;
  fileId?: string;
  agentId?: string;
  name?: string;
  prefix?: string;
  owner?: string;
  index?: number;
  dataBase64?: string;
  text?: string;
  last?: boolean;
  encoding?: string;
};

type PartialTransfer = {
  agentId: string;
  name: string;
  owner: string;
  chunks: FileChunkEvent[];
};

export type FileIngressDone = {
  fileId: string;
  agentId: string;
  name: string;
  owner: string;
  bytes: Uint8Array;
};

/** Assembles `file_put_chunk` frames until `last`, then returns the bytes. */
export class FileIngress {
  private partial = new Map<string, PartialTransfer>();

  push(msg: RunnerFileMessage): FileIngressDone | { error: string } | null {
    try {
      const fileId = assertFileId(msg.fileId ?? "");
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      const owner = msg.owner?.trim() || agentId;
      if (typeof msg.index !== "number" || !Number.isInteger(msg.index) || msg.index < 0) {
        throw new Error("chunk index gap");
      }
      if (typeof msg.dataBase64 !== "string" || typeof msg.last !== "boolean") {
        throw new Error("invalid chunk");
      }
      const chunk: FileChunkEvent = {
        type: "file_chunk",
        fileId,
        agentId,
        index: msg.index,
        dataBase64: msg.dataBase64,
        last: msg.last,
      };
      let current = this.partial.get(fileId);
      if (!current) {
        if (this.partial.size >= 8) return { error: "too many file transfers" };
        current = { agentId, name, owner, chunks: [] };
        this.partial.set(fileId, current);
      } else if (current.agentId !== agentId || current.name !== name) {
        this.partial.delete(fileId);
        return { error: "mixed file transfer" };
      }
      current.chunks.push(chunk);
      if (!chunk.last) return null;
      this.partial.delete(fileId);
      const bytes = decodeFileChunks(current.chunks);
      return { fileId, agentId, name, owner: current.owner, bytes };
    } catch (err) {
      if (msg.fileId) this.partial.delete(msg.fileId);
      return { error: publicFileError(err) };
    }
  }
}

function assertInsideWorkspace(workspace: string, target: string): string {
  const back = relative(workspace, target);
  if (isAbsolute(back) || back === ".." || back.startsWith(`..${sep}`) || back.startsWith("../")) {
    throw new Error("path escapes workspace");
  }
  return target;
}

export function workspaceDirPath(root: string, agentId: string, prefix = ""): string {
  const id = assertAgentId(agentId);
  const workspace = resolve(root, id);
  mkdirSync(workspace, { recursive: true });
  if (!prefix.trim()) return workspace;
  const rel = assertWorkspaceRelative(prefix);
  return assertInsideWorkspace(workspace, resolve(workspace, rel));
}

export function workspaceFilePath(root: string, agentId: string, name: string): string {
  const id = assertAgentId(agentId);
  const rel = assertWorkspaceRelative(name);
  const workspace = resolve(root, id);
  mkdirSync(workspace, { recursive: true });
  const target = resolve(workspace, rel);
  const back = relative(workspace, target);
  if (
    back === "" ||
    isAbsolute(back) ||
    back === ".." ||
    back.startsWith(`..${sep}`) ||
    back.startsWith("../")
  ) {
    throw new Error("path escapes workspace");
  }
  return target;
}

/** Flat listing of one directory under an agent workspace (no recursion). */
export function listWorkspaceEntries(root: string, agentId: string, prefix = ""): WorkspaceEntry[] {
  const dir = workspaceDirPath(root, agentId, prefix);
  let stats;
  try {
    stats = statSync(dir);
  } catch {
    throw new Error("file not found");
  }
  if (!stats.isDirectory()) throw new Error("not a directory");
  const prefixNorm = prefix.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const entries: WorkspaceEntry[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "." || entry.name === "..") continue;
    const childPath = join(dir, entry.name);
    let size = 0;
    let kind: "file" | "dir" = "file";
    try {
      const st = statSync(childPath);
      if (st.isDirectory()) {
        kind = "dir";
        size = 0;
      } else if (st.isFile()) {
        size = st.size;
      } else {
        continue;
      }
    } catch {
      continue;
    }
    const name = prefixNorm ? `${prefixNorm}/${entry.name}` : entry.name;
    entries.push({ name: name.replace(/\\/g, "/"), size, kind });
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return entries;
}

export function readWorkspacePreview(
  root: string,
  agentId: string,
  name: string,
): { name: string; size: number; text: string; truncated: boolean } {
  const bytes = readWorkspaceBytes(root, agentId, name);
  const truncated = bytes.length > FILE_PREVIEW_MAX_BYTES;
  const slice = truncated ? bytes.slice(0, FILE_PREVIEW_MAX_BYTES) : bytes;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(slice);
  return {
    name: assertWorkspaceRelative(name),
    size: bytes.length,
    text,
    truncated,
  };
}

export function readWorkspaceBase64(
  root: string,
  agentId: string,
  name: string,
): { name: string; size: number; encoding: "base64"; dataBase64: string } {
  const bytes = readWorkspaceBytes(root, agentId, name);
  if (bytes.length > FILE_READ_RPC_MAX_BYTES) throw new Error("file too large");
  return {
    name: assertWorkspaceRelative(name),
    size: bytes.length,
    encoding: "base64",
    dataBase64: bytesToBase64(bytes),
  };
}

export function mkdirWorkspace(root: string, agentId: string, name: string): { name: string } {
  const rel = assertWorkspaceRelative(name);
  const target = workspaceFilePath(root, agentId, rel);
  try {
    const stats = statSync(target);
    if (stats.isDirectory()) return { name: rel };
    throw new Error("not a directory");
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === "not a directory" || err.message === "path escapes workspace")
    ) {
      throw err;
    }
  }
  mkdirSync(target, { recursive: true });
  return { name: rel };
}

export function deleteWorkspaceEntry(
  root: string,
  agentId: string,
  name: string,
): { name: string } {
  const rel = assertWorkspaceRelative(name);
  const target = workspaceFilePath(root, agentId, rel);
  let stats;
  try {
    stats = statSync(target);
  } catch {
    throw new Error("file not found");
  }
  if (stats.isDirectory()) {
    try {
      rmdirSync(target);
    } catch (err) {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      if (code === "ENOTEMPTY" || code === "EEXIST") throw new Error("directory not empty");
      throw new Error("file rejected");
    }
  } else if (stats.isFile()) {
    unlinkSync(target);
  } else {
    throw new Error("not a file");
  }
  return { name: rel };
}

export function readWorkspaceBytes(root: string, agentId: string, name: string): Uint8Array {
  const target = workspaceFilePath(root, agentId, name);
  let size = 0;
  try {
    const stat = statSync(target);
    if (!stat.isFile()) throw new Error("not a file");
    size = stat.size;
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message === "not a file" || err.message === "path escapes workspace")
    ) {
      throw err;
    }
    throw new Error("file not found");
  }
  if (size > FILE_MAX_BYTES) throw new Error("file too large");
  return new Uint8Array(readFileSync(target));
}

export function writeWorkspaceBytes(
  root: string,
  agentId: string,
  name: string,
  bytes: Uint8Array,
): void {
  if (bytes.length > FILE_MAX_BYTES) throw new Error("file too large");
  const target = workspaceFilePath(root, agentId, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
}

export function publicFileError(err: unknown): string {
  const message = err instanceof Error ? err.message : "file rejected";
  const allowed = new Set([
    "invalid agent id",
    "invalid file id",
    "invalid file name",
    "invalid chunk",
    "invalid chunk size",
    "invalid base64",
    "no chunks",
    "too many chunks",
    "missing final chunk",
    "chunk index gap",
    "chunk too large",
    "empty chunk",
    "mixed file transfer",
    "file too large",
    "path escapes workspace",
    "not a file",
    "file not found",
    "too many file transfers",
    "not a directory",
    "directory not empty",
    "invalid encoding",
  ]);
  return allowed.has(message) ? message : "file rejected";
}

export type FileRpcResult =
  | { ok: true; items: WorkspaceEntry[] }
  | { ok: true; name: string; size: number; text: string; truncated: boolean }
  | { ok: true; name: string; size: number; encoding: "base64"; dataBase64: string }
  | { ok: true; name: string; size: number }
  | { ok: true; name: string }
  | { ok: false; error: string };

function decodeWriteBytes(msg: RunnerFileMessage): Uint8Array {
  const hasText = typeof msg.text === "string";
  const hasB64 = typeof msg.dataBase64 === "string";
  if (hasText === hasB64) {
    throw new Error("invalid chunk");
  }
  if (hasText) {
    return new TextEncoder().encode(msg.text);
  }
  const raw = msg.dataBase64 ?? "";
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    throw new Error("invalid base64");
  }
}

/** Sync list/read/write for SessionHub RPC (not broadcast as BotBox events). */
export function handleFileRpc(root: string, msg: RunnerFileMessage): FileRpcResult | null {
  if (msg.kind === "file_list") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const prefix = typeof msg.prefix === "string" ? msg.prefix.trim() : "";
      if (prefix) assertWorkspaceRelative(prefix);
      return { ok: true, items: listWorkspaceEntries(root, agentId, prefix) };
    } catch (err) {
      return { ok: false, error: publicFileError(err) };
    }
  }
  if (msg.kind === "file_read") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      const encoding = typeof msg.encoding === "string" ? msg.encoding.trim() : "";
      if (encoding && encoding !== "utf8" && encoding !== "base64") {
        throw new Error("invalid encoding");
      }
      if (encoding === "base64") {
        return { ok: true, ...readWorkspaceBase64(root, agentId, name) };
      }
      const preview = readWorkspacePreview(root, agentId, name);
      return { ok: true, ...preview };
    } catch (err) {
      return { ok: false, error: publicFileError(err) };
    }
  }
  if (msg.kind === "file_mkdir") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      return { ok: true, ...mkdirWorkspace(root, agentId, name) };
    } catch (err) {
      return { ok: false, error: publicFileError(err) };
    }
  }
  if (msg.kind === "file_delete") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      return { ok: true, ...deleteWorkspaceEntry(root, agentId, name) };
    } catch (err) {
      return { ok: false, error: publicFileError(err) };
    }
  }
  if (msg.kind === "file_write") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      const bytes = decodeWriteBytes(msg);
      if (bytes.length > FILE_WRITE_RPC_MAX_BYTES) throw new Error("file too large");
      writeWorkspaceBytes(root, agentId, name, bytes);
      return { ok: true, name, size: bytes.length };
    } catch (err) {
      return { ok: false, error: publicFileError(err) };
    }
  }
  return null;
}

export async function handleFileCommand(
  root: string,
  ingress: FileIngress,
  msg: RunnerFileMessage,
  send: (event: BotBoxEvent) => void,
): Promise<boolean> {
  if (msg.kind === "file_get") {
    try {
      const agentId = assertAgentId(msg.agentId ?? "");
      const name = assertWorkspaceRelative(msg.name ?? "");
      const bytes = readWorkspaceBytes(root, agentId, name);
      const transfer = await encodeFileTransfer({
        fileId:
          msg.fileId && /^[A-Za-z0-9_-]{1,80}$/.test(msg.fileId)
            ? msg.fileId
            : `file_${crypto.randomUUID().slice(0, 8)}`,
        agentId,
        name,
        owner: msg.owner?.trim() || agentId,
        bytes,
      });
      send(transfer.meta);
      for (const chunk of transfer.chunks) send(chunk);
    } catch (err) {
      send(fileErrorEvent(msg.agentId, err));
    }
    return true;
  }

  if (msg.kind === "file_put_chunk") {
    const result = ingress.push(msg);
    if (!result) return true;
    if ("error" in result) {
      send(fileErrorEvent(msg.agentId, new Error(result.error)));
      return true;
    }
    try {
      writeWorkspaceBytes(root, result.agentId, result.name, result.bytes);
      const transfer = await encodeFileTransfer({
        fileId: result.fileId,
        agentId: result.agentId,
        name: result.name,
        owner: result.owner,
        bytes: result.bytes,
      });
      send(transfer.meta);
      for (const chunk of transfer.chunks) send(chunk);
    } catch (err) {
      send(fileErrorEvent(msg.agentId, err));
    }
    return true;
  }

  return false;
}

function fileErrorEvent(agentId: string | undefined, err: unknown): BotBoxEvent {
  return {
    type: "error",
    agentId: typeof agentId === "string" ? agentId : undefined,
    code: "file_rejected",
    message: publicFileError(err),
  };
}
