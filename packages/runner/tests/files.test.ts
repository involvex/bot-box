import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeFileChunks,
  encodeFileTransfer,
  type BotBoxEvent,
  type FileChunkEvent,
} from "@botbox/protocol";
import { FileIngress, handleFileCommand, workspaceFilePath } from "../src/files.ts";

function chunkEvents(events: BotBoxEvent[]): FileChunkEvent[] {
  return events.filter((event): event is FileChunkEvent => event.type === "file_chunk");
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "botbox-files-"));
}

describe("workspace files", () => {
  test("writes chunked bytes and reads them back", async () => {
    const root = tempRoot();
    try {
      const bytes = new Uint8Array([0, 255, 10, 13, 32, 65]);
      const encoded = await encodeFileTransfer({
        fileId: "file_notes",
        agentId: "agent_1",
        name: "nested/notes.bin",
        owner: "agent_1",
        bytes,
        chunkBytes: 2,
      });
      const ingress = new FileIngress();
      const sent: BotBoxEvent[] = [];
      for (const chunk of encoded.chunks) {
        await handleFileCommand(
          root,
          ingress,
          {
            kind: "file_put_chunk",
            fileId: chunk.fileId,
            agentId: chunk.agentId,
            name: "nested/notes.bin",
            owner: "agent_1",
            index: chunk.index,
            dataBase64: chunk.dataBase64,
            last: chunk.last,
          },
          (event) => sent.push(event),
        );
      }
      const onDisk = new Uint8Array(
        readFileSync(workspaceFilePath(root, "agent_1", "nested/notes.bin")),
      );
      expect(onDisk).toEqual(bytes);
      expect(sent[0]).toMatchObject({
        type: "file_meta",
        size: bytes.length,
        sha256: encoded.meta.sha256,
      });
      expect(decodeFileChunks(chunkEvents(sent))).toEqual(bytes);

      sent.length = 0;
      await handleFileCommand(
        root,
        ingress,
        { kind: "file_get", agentId: "agent_1", name: "nested/notes.bin" },
        (event) => sent.push(event),
      );
      expect(decodeFileChunks(chunkEvents(sent))).toEqual(bytes);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects paths that leave the agent workspace", () => {
    const root = tempRoot();
    try {
      expect(() => workspaceFilePath(root, "agent_1", "../secret")).toThrow("invalid file name");
      expect(() => workspaceFilePath(root, "../agent", "notes.md")).toThrow("invalid agent id");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("file_get for a missing file is an error event", async () => {
    const root = tempRoot();
    try {
      const sent: BotBoxEvent[] = [];
      await handleFileCommand(
        root,
        new FileIngress(),
        { kind: "file_get", agentId: "agent_1", name: "missing.txt" },
        (event) => sent.push(event),
      );
      expect(sent).toEqual([
        {
          type: "error",
          agentId: "agent_1",
          code: "file_rejected",
          message: "file not found",
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
