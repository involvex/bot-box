import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  assertAgentId,
  assertFileId,
  assertWorkspaceRelative,
  decodeFileChunks,
  encodeFileTransfer,
  FILE_MAX_BYTES,
  type BotBoxEvent,
  type FileChunkEvent,
} from "@botbox/protocol";

export type RunnerFileMessage = {
  kind?: string;
  fileId?: string;
  agentId?: string;
  name?: string;
  owner?: string;
  index?: number;
  dataBase64?: string;
  last?: boolean;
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

export function workspaceFilePath(root: string, agentId: string, name: string): string {
  const id = assertAgentId(agentId);
  const rel = assertWorkspaceRelative(name);
  const workspace = resolve(root, id);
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
  ]);
  return allowed.has(message) ? message : "file rejected";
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
