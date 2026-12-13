import {
  assertAgentId,
  assertFileId,
  assertWorkspaceRelative,
  decodeFileChunks,
  encodeFileTransfer,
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
    const fileId = input.fileId ? assertFileId(input.fileId) : `file_${crypto.randomUUID().slice(0, 8)}`;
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
    const transfer = await encodeFileTransfer({ fileId, agentId, name, owner, bytes });
    return { ok: true, meta: transfer.meta, chunks: transfer.chunks };
  } catch (err) {
    const message = err instanceof Error ? err.message : "file rejected";
    return { ok: false, status: 400, error: message };
  }
}

/** Split a runner forward body into WebSocket frames that stay under 1 MiB. */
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
  if (msg.kind !== "file_put" || !Array.isArray(msg.chunks)) return [payload];
  return msg.chunks.map((chunk) =>
    JSON.stringify({
      kind: "file_put_chunk",
      fileId: msg.fileId,
      agentId: msg.agentId,
      name: msg.name,
      owner: msg.owner,
      index: chunk.index,
      dataBase64: chunk.dataBase64,
      last: chunk.last,
    }),
  );
}
