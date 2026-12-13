import type { FileChunkEvent, FileMetaEvent } from "./events.ts";

/** Raw bytes per `file_chunk`. Base64 of this size stays under a 1 MiB WebSocket frame. */
export const FILE_CHUNK_BYTES = 48 * 1024;

/** Largest file accepted on the wire. Bytes live on the runner, not in D1. */
export const FILE_MAX_BYTES = 32 * 1024 * 1024;

/** Enough chunks for FILE_MAX_BYTES at 1-byte chunks is excessive; bound DoS with headroom. */
const MAX_CHUNKS = Math.ceil(FILE_MAX_BYTES / FILE_CHUNK_BYTES) + 8;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FILE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function assertAgentId(agentId: string): string {
  if (!AGENT_ID.test(agentId)) throw new Error("invalid agent id");
  return agentId;
}

export function assertFileId(fileId: string): string {
  if (!FILE_ID.test(fileId)) throw new Error("invalid file id");
  return fileId;
}

/** Workspace-relative path. Rejects absolute paths and `..` segments. */
export function assertWorkspaceRelative(name: string): string {
  if (!name || name.length > 240 || name.includes("\0")) throw new Error("invalid file name");
  if (/^[A-Za-z]:/.test(name) || name.startsWith("/") || name.startsWith("\\")) {
    throw new Error("invalid file name");
  }
  const parts = name.split(/[/\\]+/);
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("invalid file name");
  }
  return parts.join("/");
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new Error("invalid base64");
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function encodeFileTransfer(opts: {
  fileId: string;
  agentId: string;
  name: string;
  owner: string;
  bytes: Uint8Array;
  chunkBytes?: number;
}): Promise<{ meta: FileMetaEvent; chunks: FileChunkEvent[] }> {
  const fileId = assertFileId(opts.fileId);
  const agentId = assertAgentId(opts.agentId);
  const name = assertWorkspaceRelative(opts.name);
  if (opts.bytes.length > FILE_MAX_BYTES) throw new Error("file too large");
  const chunkBytes = opts.chunkBytes ?? FILE_CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > FILE_CHUNK_BYTES) {
    throw new Error("invalid chunk size");
  }

  const chunks: FileChunkEvent[] = [];
  if (opts.bytes.length === 0) {
    chunks.push({
      type: "file_chunk",
      fileId,
      agentId,
      index: 0,
      dataBase64: "",
      last: true,
    });
  } else {
    let index = 0;
    for (let offset = 0; offset < opts.bytes.length; offset += chunkBytes) {
      const slice = opts.bytes.subarray(offset, Math.min(offset + chunkBytes, opts.bytes.length));
      chunks.push({
        type: "file_chunk",
        fileId,
        agentId,
        index,
        dataBase64: bytesToBase64(slice),
        last: offset + chunkBytes >= opts.bytes.length,
      });
      index += 1;
    }
  }

  return {
    meta: {
      type: "file_meta",
      fileId,
      agentId,
      name,
      size: opts.bytes.length,
      sha256: await sha256Hex(opts.bytes),
      owner: opts.owner.trim() || agentId,
    },
    chunks,
  };
}

export function decodeFileChunks(chunks: FileChunkEvent[]): Uint8Array {
  if (chunks.length === 0) throw new Error("no chunks");
  if (chunks.length > MAX_CHUNKS) throw new Error("too many chunks");
  const sorted = [...chunks].sort((a, b) => a.index - b.index);
  const fileId = sorted[0]!.fileId;
  const agentId = sorted[0]!.agentId;
  if (sorted.some((chunk) => chunk.fileId !== fileId || chunk.agentId !== agentId)) {
    throw new Error("mixed file transfer");
  }
  const lastCount = sorted.filter((chunk) => chunk.last).length;
  if (lastCount !== 1 || !sorted[sorted.length - 1]!.last) throw new Error("missing final chunk");

  let total = 0;
  const parts: Uint8Array[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const chunk = sorted[i]!;
    if (chunk.index !== i) throw new Error("chunk index gap");
    const bytes = base64ToBytes(chunk.dataBase64);
    if (bytes.length > FILE_CHUNK_BYTES) throw new Error("chunk too large");
    if (bytes.length === 0 && sorted.length !== 1) throw new Error("empty chunk");
    total += bytes.length;
    if (total > FILE_MAX_BYTES) throw new Error("file too large");
    parts.push(bytes);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
