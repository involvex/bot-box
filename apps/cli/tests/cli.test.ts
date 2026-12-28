import { describe, expect, test } from "bun:test";
import { parseArgs } from "../src/args.ts";
import { runCli } from "../src/cli.ts";

describe("parseArgs", () => {
  test("reads global --json --team and command options", () => {
    const parsed = parseArgs(
      ["--json", "--team", "ops", "files", "put", "--agent", "agent_1", "--name", "a.txt"],
      {},
    );
    expect(parsed.flags.json).toBe(true);
    expect(parsed.flags.team).toBe("ops");
    expect(parsed.flags.token).toBe("");
    expect(parsed.positionals).toEqual(["files", "put"]);
    expect(parsed.options.agent).toBe("agent_1");
    expect(parsed.options.name).toBe("a.txt");
  });

  test("defaults team from env", () => {
    const parsed = parseArgs(["health"], {
      BOTBOX_TEAM_ID: "team-a",
      BOTBOX_WORKER_URL: "http://w/",
    });
    expect(parsed.flags.team).toBe("team-a");
    expect(parsed.flags.workerUrl).toBe("http://w");
  });

  test("reads --token and BOTBOX_OPERATOR_TOKEN", () => {
    const fromFlag = parseArgs(["--token", "op-secret", "health"], {});
    expect(fromFlag.flags.token).toBe("op-secret");
    const fromEnv = parseArgs(["health"], { BOTBOX_OPERATOR_TOKEN: "env-secret" });
    expect(fromEnv.flags.token).toBe("env-secret");
  });
});

describe("runCli", () => {
  test("health prints JSON when --json", async () => {
    const lines: string[] = [];
    const code = await runCli(["--json", "health"], {
      fetch: async () =>
        new Response(JSON.stringify({ ok: true, env: "test" }), {
          headers: { "content-type": "application/json" },
        }),
      stdout: (line) => lines.push(line),
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(JSON.parse(lines.join("\n"))).toEqual({ ok: true, env: "test" });
  });

  test("teams create posts label", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const code = await runCli(["--json", "teams", "create", "--label", "Ops"], {
      fetch: async (input, init) => {
        const url = String(input);
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        return new Response(
          JSON.stringify({
            id: "team-ops",
            label: "Ops",
            joinToken: "tok",
            createdAt: "2026-01-01T00:00:00.000Z",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(calls[0]?.url).toContain("/v1/teams");
    expect(calls[0]?.body).toEqual({ label: "Ops" });
  });

  test("queue list requests team and optional status", async () => {
    const urls: string[] = [];
    const code = await runCli(["--json", "--team", "ops", "queue", "list", "--status", "pending"], {
      fetch: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ items: [] }), {
          headers: { "content-type": "application/json" },
        });
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(urls[0]).toContain("/v1/queues?");
    expect(urls[0]).toContain("teamId=ops");
    expect(urls[0]).toContain("status=pending");
  });

  test("queue approve includes teamId", async () => {
    const bodies: unknown[] = [];
    const code = await runCli(["--team", "ops", "queue", "approve", "task_1"], {
      fetch: async (_input, init) => {
        bodies.push(init?.body ? JSON.parse(String(init.body)) : null);
        return new Response(JSON.stringify({ ok: true, taskId: "task_1", status: "approved" }), {
          status: 202,
        });
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(bodies[0]).toEqual({ teamId: "ops" });
  });

  test("market approve sends operator bearer token", async () => {
    const headers: Array<Record<string, string> | undefined> = [];
    const code = await runCli(["--token", "op-secret", "market", "approve", "sub_1"], {
      fetch: async (_input, init) => {
        headers.push(init?.headers as Record<string, string> | undefined);
        return new Response(
          JSON.stringify({
            submission: { id: "sub_1", status: "approved" },
            listing: { slug: "x" },
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(headers[0]?.authorization).toBe("Bearer op-secret");
  });

  test("operator token stays off open CLI routes", async () => {
    const headers: Array<Record<string, string> | undefined> = [];
    const code = await runCli(["--token", "op-secret", "--json", "teams", "list"], {
      fetch: async (_input, init) => {
        headers.push(init?.headers as Record<string, string> | undefined);
        return new Response(JSON.stringify({ items: [] }), {
          headers: { "content-type": "application/json" },
        });
      },
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(headers[0]?.authorization).toBeUndefined();
  });

  test("files mkdir and rm hit workspace routes", async () => {
    const calls: Array<{ method?: string; url: string; body: unknown }> = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        method: init?.method,
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: url.includes("/mkdir") ? 201 : 200,
        headers: { "content-type": "application/json" },
      });
    };
    const mkdirCode = await runCli(
      ["--json", "--team", "ops", "files", "mkdir", "--agent", "agent_1", "--name", "notes"],
      { fetch, stdout: () => {}, stderr: () => {} },
    );
    const rmCode = await runCli(
      ["--json", "--team", "ops", "files", "rm", "--agent", "agent_1", "--name", "notes/a.txt"],
      { fetch, stdout: () => {}, stderr: () => {} },
    );
    expect(mkdirCode).toBe(0);
    expect(rmCode).toBe(0);
    expect(calls[0]?.url).toContain("/v1/workspace/mkdir");
    expect(calls[0]?.body).toEqual({ agentId: "agent_1", name: "notes", teamId: "ops" });
    expect(calls[1]?.method).toBe("DELETE");
    expect(calls[1]?.url).toContain("/v1/workspace/files?");
    expect(calls[1]?.url).toContain("name=notes%2Fa.txt");
  });

  test("files cat --base64 requests encoding", async () => {
    const urls: string[] = [];
    const code = await runCli(
      ["--json", "files", "cat", "--agent", "agent_1", "--name", "shot.png", "--base64"],
      {
        fetch: async (input) => {
          urls.push(String(input));
          return new Response(
            JSON.stringify({ name: "shot.png", encoding: "base64", dataBase64: "AQID" }),
            { headers: { "content-type": "application/json" } },
          );
        },
        stdout: () => {},
        stderr: () => {},
      },
    );
    expect(code).toBe(0);
    expect(urls[0]).toContain("encoding=base64");
  });

  test("unknown command exits 2", async () => {
    const err: string[] = [];
    const code = await runCli(["nope"], {
      stdout: () => {},
      stderr: (line) => err.push(line),
    });
    expect(code).toBe(2);
    expect(err[0]).toContain("unknown command");
  });

  test("chat streams SSE deltas", async () => {
    const out: string[] = [];
    const sse = ['data: {"type":"delta","text":"hi"}\n\n', 'data: {"type":"done"}\n\n'].join("");
    const code = await runCli(
      ["chat", "--agent", "agent_1", "--provider", "default_openai", "--message", "hello"],
      {
        fetch: async () =>
          new Response(sse, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        stdout: (line) => out.push(line),
        stderr: () => {},
      },
    );
    expect(code).toBe(0);
    expect(out.join("")).toContain("hi");
  });

  test("connection failure names the worker URL", async () => {
    const err: string[] = [];
    const code = await runCli(["health"], {
      env: { BOTBOX_WORKER_URL: "http://127.0.0.1:8787" },
      fetch: async () => {
        throw new Error("Unable to connect. Is the computer able to access the url?");
      },
      stdout: () => {},
      stderr: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(err[0]).toContain("Worker unreachable at http://127.0.0.1:8787");
    expect(err[0]).toContain("bun run --filter @botbox/worker dev");
  });
});
