import {
  assertAgentId,
  assertFileId,
  assertWorkspaceRelative,
  decodeFileChunks,
  sha256Hex,
  type FileChunkEvent,
  type FileMetaEvent,
} from "@botbox/protocol";

export async function persistFileMeta(db: D1Database, meta: FileMetaEvent): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO file_meta (id, agent_id, name, size, sha256, owner, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      meta.fileId,
      meta.agentId,
      meta.name,
      meta.size,
      meta.sha256,
      meta.owner,
      new Date().toISOString(),
    )
    .run();
}

export type FileUploadInput = {
  fileId?: string;
  agentId?: string;
  name?: string;
  owner?: string;
  chunks?: Array<{
    index?: number;
    dataBase64?: string;
    last?: boolean;
    fileId?: string;
    agentId?: string;
  }>;
};

/**
 * Validate upload chunks and build file_meta without re-encoding.
 * Callers forward each chunk as its own `file_put_chunk` WS frame.
 */
export async function planFileUpload(
  input: FileUploadInput,
): Promise<
  | { ok: true; meta: FileMetaEvent; chunks: FileChunkEvent[] }
  | { ok: false; status: 400; error: string }
> {
  try {
    const agentId = assertAgentId(input.agentId ?? "");
    const name = assertWorkspaceRelative(input.name ?? "");
    const owner = input.owner?.trim() || agentId;
    const fileId = input.fileId
      ? assertFileId(input.fileId)
      : `file_${crypto.randomUUID().slice(0, 8)}`;
    if (!Array.isArray(input.chunks) || input.chunks.length === 0) {
      return { ok: false, status: 400, error: "no chunks" };
    }
    const chunks: FileChunkEvent[] = input.chunks.map((chunk) => ({
      type: "file_chunk",
      fileId,
      agentId,
      index: chunk.index ?? -1,
      dataBase64: chunk.dataBase64 ?? "",
      last: chunk.last === true,
    }));
    const bytes = decodeFileChunks(chunks);
    const meta: FileMetaEvent = {
      type: "file_meta",
      fileId,
      agentId,
      name,
      size: bytes.length,
      sha256: await sha256Hex(bytes),
      owner,
    };
    return { ok: true, meta, chunks };
  } catch (err) {
    const message = err instanceof Error ? err.message : "file rejected";
    return { ok: false, status: 400, error: message };
  }
}

/** One SessionHub forward body per chunk (keeps each WS frame under 1 MiB). */
export function filePutChunkFrames(
  meta: Pick<FileMetaEvent, "fileId" | "agentId" | "name" | "owner">,
  chunks: FileChunkEvent[],
): string[] {
  return chunks.map((chunk) =>
    JSON.stringify({
      kind: "file_put_chunk",
      fileId: meta.fileId,
      agentId: meta.agentId,
      name: meta.name,
      owner: meta.owner,
      index: chunk.index,
      dataBase64: chunk.dataBase64,
      last: chunk.last,
    }),
  );
}

/**
 * Split a legacy `file_put` forward body into per-chunk WS frames.
 * Prefer `filePutChunkFrames` so the worker never builds one mega JSON.
 */
export function runnerFramesForForward(payload: string): string[] {
  let msg: {
    kind?: string;
    fileId?: string;
    agentId?: string;
    name?: string;
    owner?: string;
    chunks?: FileChunkEvent[];
  };
  try {
    msg = JSON.parse(payload) as typeof msg;
  } catch {
    return [payload];
  }
  if (msg.kind === "file_put_chunk") return [payload];
  if (msg.kind !== "file_put" || !Array.isArray(msg.chunks)) return [payload];
  return filePutChunkFrames(
    {
      fileId: msg.fileId ?? "",
      agentId: msg.agentId ?? "",
      name: msg.name ?? "",
      owner: msg.owner ?? "",
    },
    msg.chunks,
  );
}
