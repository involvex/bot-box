#!/usr/bin/env bun

const workerUrl = process.env.BOTBOX_WORKER_URL ?? "http://127.0.0.1:8787";

async function main() {
  const [cmd, ...rest] = Bun.argv.slice(2);
  switch (cmd) {
    case "health": {
      const res = await fetch(`${workerUrl}/v1/health`);
      console.log(await res.json());
      break;
    }
    case "providers": {
      const res = await fetch(`${workerUrl}/v1/providers`);
      console.log(JSON.stringify(await res.json(), null, 2));
      break;
    }
    case "pair": {
      const res = await fetch(`${workerUrl}/v1/pair`, { method: "POST" });
      console.log(JSON.stringify(await res.json(), null, 2));
      break;
    }
    case "pair-complete": {
      const code = rest[0];
      if (!code) {
        console.error("usage: botbox pair-complete <code>");
        process.exit(2);
      }
      const res = await fetch(`${workerUrl}/v1/pair/complete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      console.log(JSON.stringify(await res.json(), null, 2));
      break;
    }
    case "runner-status": {
      const res = await fetch(`${workerUrl}/v1/health`);
      console.log({
        worker: await res.json(),
        hint: "runner connects via /v1/runner/ws?team=<id> with BOTBOX_TEAM_ID + BOTBOX_RUNNER_TOKEN",
      });
      break;
    }
    default:
      console.log(`botbox <health|providers|pair|pair-complete|runner-status>
  BOTBOX_WORKER_URL=${workerUrl}`);
      process.exit(cmd ? 2 : 0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
