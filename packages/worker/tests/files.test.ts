import { describe, expect, test } from "bun:test";
import { encodeFileTransfer } from "@botbox/protocol";
import worker, { type Env } from "../src/index.ts";
import { filePutChunkFrames, planFileUpload, runnerFramesForForward } from "../src/files.ts";

describe("planFileUpload", () => {
  test("keeps bytes and hashes them", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const encoded = await encodeFileTransfer({
      fileId: "file_up",
      agentId: "agent_1",
      name: "a.bin",
      owner: "agent_1",
      bytes,
      chunkBytes: 2,
    });
    const plan = await planFileUpload({
      fileId: "file_up",
      agentId: "agent_1",
      name: "a.bin",
      chunks: encoded.chunks,
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.meta.sha256).toBe(encoded.meta.sha256);
    expect(plan.meta.size).toBe(5);
  });

  test("rejects a path escape before any bytes are accepted", async () => {
    const plan = await planFileUpload({
      agentId: "agent_1",
      name: "../secret",
      chunks: [{ index: 0, dataBase64: "YQ==", last: true }],
    });
    expect(plan).toEqual({ ok: false, status: 400, error: "invalid file name" });
  });
});

describe("filePutChunkFrames", () => {
  test("emits one frame per chunk under the WS size guard", async () => {
    const encoded = await encodeFileTransfer({
      fileId: "file_up",
      agentId: "agent_1",
      name: "a.bin",
      owner: "agent_1",
      bytes: new Uint8Array([1, 2, 3, 4]),
      chunkBytes: 2,
    });
    const frames = filePutChunkFrames(encoded.meta, encoded.chunks);
    expect(frames).toHaveLength(2);
    expect(JSON.parse(frames[0]!).kind).toBe("file_put_chunk");
    expect(JSON.parse(frames[1]!).last).toBe(true);
    expect(frames.every((frame) => frame.length < 900_000)).toBe(true);
  });
});

describe("runnerFramesForForward", () => {
  test("splits a legacy file_put into one frame per chunk", async () => {
    const encoded = await encodeFileTransfer({
      fileId: "file_up",
      agentId: "agent_1",
      name: "a.bin",
      owner: "agent_1",
      bytes: new Uint8Array([1, 2, 3, 4]),
      chunkBytes: 2,
    });
    const frames = runnerFramesForForward(
      JSON.stringify({
        kind: "file_put",
        fileId: "file_up",
        agentId: "agent_1",
        name: "a.bin",
        owner: "agent_1",
        chunks: encoded.chunks,
      }),
    );
    expect(frames).toHaveLength(2);
    expect(JSON.parse(frames[1]!).last).toBe(true);
    expect(frames.every((frame) => frame.length < 900_000)).toBe(true);
  });

  test("passes through a single file_put_chunk frame", () => {
    const frame = JSON.stringify({
      kind: "file_put_chunk",
      fileId: "file_up",
      agentId: "agent_1",
      name: "a.bin",
      owner: "agent_1",
      index: 0,
      dataBase64: "YQ==",
      last: true,
    });
    expect(runnerFramesForForward(frame)).toEqual([frame]);
  });
});

describe("POST /v1/files", () => {
  test("forwards each chunk as its own frame and returns metadata", async () => {
    const encoded = await encodeFileTransfer({
      fileId: "file_http",
      agentId: "agent_1",
      name: "note.txt",
      owner: "agent_1",
      bytes: new TextEncoder().encode("hello"),
      chunkBytes: 2,
    });
    const forwarded: string[] = [];
    const env = fakeEnv(forwarded, 200);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/files", {
        method: "POST",
        body: JSON.stringify({
          fileId: "file_http",
          agentId: "agent_1",
          name: "note.txt",
          chunks: encoded.chunks,
        }),
      }),
      env,
    );
    expect(res.status).toBe(201);
    const meta = (await res.json()) as { type: string; sha256: string; size: number };
    expect(meta.type).toBe("file_meta");
    expect(meta.size).toBe(5);
    expect(meta.sha256).toBe(encoded.meta.sha256);
    expect(forwarded).toHaveLength(encoded.chunks.length);
    expect(forwarded.every((body) => JSON.parse(body).kind === "file_put_chunk")).toBe(true);
    expect(JSON.parse(forwarded.at(-1)!).last).toBe(true);
  });

  test("does not claim success when the runner is down", async () => {
    const encoded = await encodeFileTransfer({
      fileId: "file_http",
      agentId: "agent_1",
      name: "note.txt",
      owner: "agent_1",
      bytes: new Uint8Array([1]),
    });
    const env = fakeEnv([], 503);
    const res = await worker.fetch(
      new Request("https://worker.test/v1/files", {
        method: "POST",
        body: JSON.stringify({
          fileId: "file_http",
          agentId: "agent_1",
          name: "note.txt",
          chunks: encoded.chunks,
        }),
      }),
      env,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "runner_unavailable" });
  });
});

describe("workspace file RPC routes", () => {
  test("reads utf8 preview by default and base64 when asked", async () => {
    const env = fakeRpcEnv((body) => {
      const msg = JSON.parse(body) as { kind?: string; encoding?: string; name?: string };
      expect(msg.kind).toBe("file_read");
      if (msg.encoding === "base64") {
        return {
          ok: true,
          name: msg.name,
          size: 3,
          encoding: "base64",
          dataBase64: "AQID",
        };
      }
      return { ok: true, name: msg.name, size: 8, text: "hi there", truncated: false };
    });
    const preview = await worker.fetch(
      new Request(
        "https://worker.test/v1/workspace/files/content?agentId=agent_1&name=hello.txt&teamId=global",
      ),
      env,
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ text: "hi there", truncated: false });

    const binary = await worker.fetch(
      new Request(
        "https://worker.test/v1/workspace/files/content?agentId=agent_1&name=shot.png&teamId=global&encoding=base64",
      ),
      env,
    );
    expect(binary.status).toBe(200);
    expect(await binary.json()).toMatchObject({
      encoding: "base64",
      dataBase64: "AQID",
      name: "shot.png",
    });
  });

  test("mkdir and delete forward runner RPC", async () => {
    const kinds: string[] = [];
    const env = fakeRpcEnv((body) => {
      const msg = JSON.parse(body) as { kind?: string; name?: string };
      kinds.push(msg.kind ?? "");
      return { ok: true, name: msg.name };
    });
    const mkdir = await worker.fetch(
      new Request("https://worker.test/v1/workspace/mkdir", {
        method: "POST",
        body: JSON.stringify({ agentId: "agent_1", name: "notes", teamId: "global" }),
      }),
      env,
    );
    expect(mkdir.status).toBe(201);
    expect(await mkdir.json()).toMatchObject({ ok: true, name: "notes" });

    const removed = await worker.fetch(
      new Request(
        "https://worker.test/v1/workspace/files?agentId=agent_1&name=notes%2Fa.txt&teamId=global",
        { method: "DELETE" },
      ),
      env,
    );
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ ok: true, name: "notes/a.txt" });
    expect(kinds).toEqual(["file_mkdir", "file_delete"]);
  });

  test("rejects a path escape on delete", async () => {
    const env = fakeRpcEnv(() => ({ ok: true }));
    const res = await worker.fetch(
      new Request(
        "https://worker.test/v1/workspace/files?agentId=agent_1&name=../secret&teamId=global",
        { method: "DELETE" },
      ),
      env,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid file name" });
  });
});

function fakeRpcEnv(reply: (body: string) => Record<string, unknown>): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no d1");
      },
    },
    SESSION_HUB: {
      idFromName() {
        return "global";
      },
      get() {
        return {
          fetch: async (input: Request | string, init?: RequestInit) => {
            const url = typeof input === "string" ? input : input.url;
            if (url.includes("/runner/rpc")) {
              const body = init?.body ?? (typeof input === "string" ? "" : await input.text());
              return new Response(JSON.stringify(reply(String(body))));
            }
            return new Response(JSON.stringify({ error: "runner_unavailable" }), { status: 503 });
          },
        };
      },
    },
  } as unknown as Env;
}

function fakeEnv(forwarded: string[], forwardStatus: number): Env {
  return {
    DB: {
      prepare() {
        throw new Error("no d1");
      },
    },
    SESSION_HUB: {
      idFromName() {
        return "global";
      },
      get() {
        return {
          fetch: async (input: Request | string, init?: RequestInit) => {
            const url = typeof input === "string" ? input : input.url;
            if (url.includes("/runner/forward")) {
              const body = init?.body ?? (typeof input === "string" ? "" : await input.text());
              forwarded.push(String(body));
              return new Response(JSON.stringify({ error: "runner_unavailable" }), {
                status: forwardStatus,
              });
            }
            return new Response(JSON.stringify({ ok: true }));
          },
        };
      },
    },
  } as unknown as Env;
}
