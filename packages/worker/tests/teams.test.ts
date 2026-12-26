import { describe, expect, test } from "bun:test";
import worker from "../src/index.ts";
import {
  createTeam,
  joinTokenAllowedForTeam,
  joinTokenMatches,
  rememberTeam,
  resetMemoryTeams,
  resolveTeamId,
} from "../src/teams.ts";

describe("team helpers", () => {
  test("resolveTeamId defaults to global", () => {
    expect(resolveTeamId(undefined)).toBe("global");
    expect(resolveTeamId("team-ops")).toBe("team-ops");
  });

  test("joinTokenMatches allows empty-empty", () => {
    expect(joinTokenMatches("", "")).toBe(true);
    expect(joinTokenMatches("", "x")).toBe(false);
    expect(joinTokenMatches("secret", "secret")).toBe(true);
  });

  test("non-global teams reject an empty join token", () => {
    expect(joinTokenAllowedForTeam("team-ops", "", "")).toBe(false);
    expect(joinTokenAllowedForTeam("team-ops", "secret", "secret")).toBe(true);
    expect(joinTokenAllowedForTeam("global", "", "")).toBe(true);
  });

  test("createTeam mints a token", () => {
    const team = createTeam({ label: "Ops desk" });
    expect(team.id).toBe("team-ops-desk");
    expect(team.joinToken.length).toBeGreaterThan(8);
  });
});

describe("team routes", () => {
  const hubCalls: string[] = [];
  const env = {
    BOTBOX_ENV: "test",
    DB: undefined,
    SESSION_HUB: {
      idFromName(name: string) {
        return name;
      },
      get(id: string) {
        return {
          fetch: async (input: Request | string) => {
            const url = typeof input === "string" ? input : input.url;
            hubCalls.push(`${id} ${url}`);
            if (url.includes("/runner/status")) {
              return Response.json({
                type: "runner_status",
                runnerId: "runner_default",
                status: id === "team-ops-desk" ? "disconnected" : "disconnected",
              });
            }
            return new Response(JSON.stringify({ ok: true }));
          },
        };
      },
    },
  } as never;

  test("lists the global team without D1", async () => {
    resetMemoryTeams();
    const res = await worker.fetch(new Request("http://localhost/v1/teams"), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string }[] };
    expect(body.items.some((item) => item.id === "global")).toBe(true);
  });

  test("creates a team and returns join token", async () => {
    resetMemoryTeams();
    const res = await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Ops desk" }),
      }),
      env,
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; joinToken: string; label: string };
    expect(body.id).toBe("team-ops-desk");
    expect(body.label).toBe("Ops desk");
    expect(body.joinToken.length).toBeGreaterThan(8);

    const get = await worker.fetch(new Request("http://localhost/v1/teams/team-ops-desk"), env);
    expect(get.status).toBe(200);
    const one = (await get.json()) as { runnerStatus: string; joinToken: string };
    expect(one.runnerStatus).toBe("disconnected");
    expect(one.joinToken).toBe(body.joinToken);
  });

  test("duplicate team id is 409", async () => {
    resetMemoryTeams();
    await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Dup", id: "team-dup" }),
      }),
      env,
    );
    const again = await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Dup", id: "team-dup" }),
      }),
      env,
    );
    expect(again.status).toBe(409);
  });

  test("runner ws rejects a bad join token", async () => {
    resetMemoryTeams();
    const created = await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Secure" }),
      }),
      env,
    );
    const team = (await created.json()) as { id: string };
    const res = await worker.fetch(
      new Request(`http://localhost/v1/runner/ws?team=${team.id}`, {
        headers: { authorization: "Bearer wrong" },
      }),
      env,
    );
    expect(res.status).toBe(401);
  });

  test("runner ws rejects empty token on a non-global team", async () => {
    resetMemoryTeams();
    rememberTeam({
      id: "team-empty",
      label: "Empty",
      joinToken: "",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const res = await worker.fetch(
      new Request("http://localhost/v1/runner/ws?team=team-empty"),
      env,
    );
    expect(res.status).toBe(401);
  });

  test("rotate closes the runner and the old token cannot rejoin", async () => {
    resetMemoryTeams();
    hubCalls.length = 0;
    const created = await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Rotate me", id: "team-rotate" }),
      }),
      env,
    );
    const team = (await created.json()) as { id: string; joinToken: string };
    const rotatedRes = await worker.fetch(
      new Request(`http://localhost/v1/teams/${team.id}/rotate-token`, { method: "POST" }),
      env,
    );
    expect(rotatedRes.status).toBe(200);
    const rotated = (await rotatedRes.json()) as { joinToken: string };
    expect(rotated.joinToken).not.toBe(team.joinToken);
    expect(hubCalls.some((call) => call.includes("/runner/disconnect"))).toBe(true);

    const oldJoin = await worker.fetch(
      new Request(`http://localhost/v1/runner/ws?team=${team.id}`, {
        headers: { authorization: `Bearer ${team.joinToken}` },
      }),
      env,
    );
    expect(oldJoin.status).toBe(401);
  });

  test("delete removes a team and refuses global", async () => {
    resetMemoryTeams();
    hubCalls.length = 0;
    await worker.fetch(
      new Request("http://localhost/v1/teams", {
        method: "POST",
        body: JSON.stringify({ label: "Gone", id: "team-gone" }),
      }),
      env,
    );
    const del = await worker.fetch(
      new Request("http://localhost/v1/teams/team-gone", { method: "DELETE" }),
      env,
    );
    expect(del.status).toBe(200);
    expect(hubCalls.some((call) => call.includes("/runner/disconnect"))).toBe(true);

    const listed = await worker.fetch(new Request("http://localhost/v1/teams"), env);
    const body = (await listed.json()) as { items: { id: string }[] };
    expect(body.items.some((item) => item.id === "team-gone")).toBe(false);

    const missing = await worker.fetch(new Request("http://localhost/v1/teams/team-gone"), env);
    expect(missing.status).toBe(404);

    const globalDel = await worker.fetch(
      new Request("http://localhost/v1/teams/global", { method: "DELETE" }),
      env,
    );
    expect(globalDel.status).toBe(400);
  });
});
