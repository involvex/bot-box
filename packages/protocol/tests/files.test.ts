import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertWorkspaceRelative,
  decodeFileChunks,
  encodeFileTransfer,
  FILE_MAX_BYTES,
  sha256Hex,
} from "../src/files.ts";
import type { FileChunkEvent } from "../src/events.ts";

describe("encodeFileTransfer", () => {
  test("round-trips binary bytes across chunk boundaries", async () => {
    const bytes = new Uint8Array([0, 255, 10, 13, 32]);
    const transfer = await encodeFileTransfer({
      fileId: "file_bin",
      agentId: "agent_1",
      name: "notes/a.bin",
      owner: "agent_1",
      bytes,
      chunkBytes: 2,
    });
    expect(transfer.chunks.map((chunk) => chunk.index)).toEqual([0, 1, 2]);
    expect(transfer.chunks.filter((chunk) => chunk.last)).toHaveLength(1);
    expect(transfer.meta.size).toBe(5);
    expect(transfer.meta.name).toBe("notes/a.bin");
    expect(transfer.meta.sha256).toBe(await sha256Hex(bytes));
    expect(decodeFileChunks(transfer.chunks)).toEqual(bytes);
  });

  test("empty file is one final chunk", async () => {
    const transfer = await encodeFileTransfer({
      fileId: "file_empty",
      agentId: "agent_1",
      name: "empty.txt",
      owner: "agent_1",
      bytes: new Uint8Array(),
    });
    expect(transfer.chunks).toEqual([
      {
        type: "file_chunk",
        fileId: "file_empty",
        agentId: "agent_1",
        index: 0,
        dataBase64: "",
        last: true,
      },
    ]);
    expect(transfer.meta.sha256).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(decodeFileChunks(transfer.chunks)).toEqual(new Uint8Array());
  });

  test("hello fixture decodes", () => {
    const raw = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "fixtures", "file_chunk.json"), "utf8"),
    ) as FileChunkEvent;
    expect(decodeFileChunks([raw])).toEqual(new TextEncoder().encode("hello"));
  });

  test("rejects workspace escape and a missing final chunk", async () => {
    expect(() => assertWorkspaceRelative("../secret")).toThrow("invalid file name");
    expect(() => assertWorkspaceRelative("/etc/passwd")).toThrow("invalid file name");
    const transfer = await encodeFileTransfer({
      fileId: "file_1",
      agentId: "agent_1",
      name: "a.txt",
      owner: "agent_1",
      bytes: new Uint8Array([1, 2, 3, 4]),
      chunkBytes: 2,
    });
    expect(() => decodeFileChunks(transfer.chunks.slice(0, 1))).toThrow("missing final chunk");
  });

  test("rejects files over the 32 MiB cap", async () => {
    expect(FILE_MAX_BYTES).toBe(32 * 1024 * 1024);
    await expect(
      encodeFileTransfer({
        fileId: "file_big",
        agentId: "agent_1",
        name: "big.bin",
        owner: "agent_1",
        bytes: new Uint8Array(FILE_MAX_BYTES + 1),
      }),
    ).rejects.toThrow("file too large");
  });
});
