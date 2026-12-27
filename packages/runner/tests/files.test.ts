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
import {
  FileIngress,
  handleFileCommand,
  handleFileRpc,
  listWorkspaceEntries,
  writeWorkspaceBytes,
  workspaceFilePath,
} from "../src/files.ts";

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

  test("lists workspace entries and reads a text preview via RPC", () => {
    const root = tempRoot();
    try {
      writeWorkspaceBytes(root, "agent_1", "hello.txt", new TextEncoder().encode("hi there"));
      writeWorkspaceBytes(root, "agent_1", "nested/a.md", new TextEncoder().encode("# a"));
      const top = listWorkspaceEntries(root, "agent_1");
      expect(top.map((row) => row.name).sort()).toEqual(["hello.txt", "nested"]);
      expect(top.find((row) => row.name === "nested")?.kind).toBe("dir");
      const nested = listWorkspaceEntries(root, "agent_1", "nested");
      expect(nested).toEqual([{ name: "nested/a.md", size: 3, kind: "file" }]);
      expect(handleFileRpc(root, { kind: "file_list", agentId: "agent_1" })).toEqual({
        ok: true,
        items: top,
      });
      expect(
        handleFileRpc(root, { kind: "file_read", agentId: "agent_1", name: "hello.txt" }),
      ).toEqual({
        ok: true,
        name: "hello.txt",
        size: 8,
        text: "hi there",
        truncated: false,
      });
      expect(
        handleFileRpc(root, { kind: "file_list", agentId: "agent_1", prefix: "../x" }),
      ).toEqual({
        ok: false,
        error: "invalid file name",
      });
      expect(
        handleFileRpc(root, {
          kind: "file_write",
          agentId: "agent_1",
          name: "smoke.txt",
          text: "uploaded",
        }),
      ).toEqual({ ok: true, name: "smoke.txt", size: 8 });
      expect(
        handleFileRpc(root, { kind: "file_read", agentId: "agent_1", name: "smoke.txt" }),
      ).toMatchObject({ ok: true, text: "uploaded" });
      expect(
        handleFileRpc(root, {
          kind: "file_write",
          agentId: "agent_1",
          name: "bin.dat",
          dataBase64: Buffer.from([1, 2, 3]).toString("base64"),
        }),
      ).toEqual({ ok: true, name: "bin.dat", size: 3 });
      expect(
        handleFileRpc(root, { kind: "file_write", agentId: "agent_1", name: "x.txt" }),
      ).toEqual({ ok: false, error: "invalid chunk" });
      expect(
        handleFileRpc(root, {
          kind: "file_read",
          agentId: "agent_1",
          name: "bin.dat",
          encoding: "base64",
        }),
      ).toEqual({
        ok: true,
        name: "bin.dat",
        size: 3,
        encoding: "base64",
        dataBase64: Buffer.from([1, 2, 3]).toString("base64"),
      });
      expect(
        handleFileRpc(root, {
          kind: "file_read",
          agentId: "agent_1",
          name: "hello.txt",
          encoding: "hex",
        }),
      ).toEqual({ ok: false, error: "invalid encoding" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("mkdir survives listing and delete removes a file", () => {
    const root = tempRoot();
    try {
      expect(
        handleFileRpc(root, { kind: "file_mkdir", agentId: "agent_1", name: "notes" }),
      ).toEqual({ ok: true, name: "notes" });
      writeWorkspaceBytes(root, "agent_1", "notes/a.txt", new TextEncoder().encode("a"));
      const listed = listWorkspaceEntries(root, "agent_1");
      expect(listed.some((row) => row.name === "notes" && row.kind === "dir")).toBe(true);
      expect(
        handleFileRpc(root, { kind: "file_delete", agentId: "agent_1", name: "notes" }),
      ).toEqual({ ok: false, error: "directory not empty" });
      expect(
        handleFileRpc(root, { kind: "file_delete", agentId: "agent_1", name: "notes/a.txt" }),
      ).toEqual({ ok: true, name: "notes/a.txt" });
      expect(listWorkspaceEntries(root, "agent_1", "notes")).toEqual([]);
      expect(
        handleFileRpc(root, { kind: "file_delete", agentId: "agent_1", name: "notes" }),
      ).toEqual({ ok: true, name: "notes" });
      expect(listWorkspaceEntries(root, "agent_1").some((row) => row.name === "notes")).toBe(false);
      expect(
        handleFileRpc(root, { kind: "file_mkdir", agentId: "agent_1", name: "../escape" }),
      ).toEqual({ ok: false, error: "invalid file name" });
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
