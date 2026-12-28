#!/usr/bin/env bun

const workerUrl = process.env.BOTBOX_WORKER_URL ?? "http://127.0.0.1:8787";
const port = Number(process.env.PORT ?? 8788);

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Bot-Box Pairing</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, ui-sans-serif, system-ui, sans-serif; }
    html, body { height: 100%; }
    body { margin: 0; background: #0f1115; color: #e8eaed; min-height: 100%; display: grid; place-items: start center; overflow: auto; }
    main { width: min(520px, 92vw); display: grid; gap: 1rem; padding: 16px 0 24px; }
    h1 { font-size: 1.4rem; margin: 0; letter-spacing: -0.02em; }
    h2 { font-size: 1rem; margin: 0; color: #e8eaed; }
    p { margin: 0; color: #9aa0a6; line-height: 1.45; }
    button { background: #8ab4f8; color: #0f1115; border: 0; border-radius: 8px; padding: 0.7rem 1rem; font-weight: 600; cursor: pointer; }
    button.secondary { background: #1a1d24; color: #e8eaed; border: 1px solid #2a2f3a; }
    input { background: #1a1d24; color: #e8eaed; border: 1px solid #2a2f3a; border-radius: 8px; padding: 0.65rem 0.75rem; width: 100%; box-sizing: border-box; }
    code, pre { background: #1a1d24; border-radius: 8px; padding: 0.75rem 1rem; display: block; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
    .row { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
    .ok { color: #81c995; }
    .bad { color: #f28b82; }
    .muted { color: #9aa0a6; font-size: 0.9rem; }
  </style>
</head>
<body>
  <main>
    <h1>Bot-Box</h1>
    <p>Pair a device, mint a team join token for the runner, and check worker health. Chat stays in the Rune client.</p>
    <div id="health">Checking worker…</div>

    <h2>Device pairing</h2>
    <button id="pair">Create pairing code</button>
    <pre id="pair-out">No pairing code yet.</pre>

    <h2>Team tunnels</h2>
    <p class="muted">One active runner per team. Set <code>BOTBOX_TEAM_ID</code> and <code>BOTBOX_RUNNER_TOKEN</code> on the runner.</p>
    <div class="row">
      <input id="team-label" placeholder="Team label (e.g. Ops desk)" />
      <button id="team-create">Create team</button>
      <button id="team-refresh" class="secondary">Refresh teams</button>
    </div>
    <div id="team-out">No teams loaded yet.</div>
  </main>
  <script>
    const workerUrl = ${JSON.stringify(workerUrl)};
    const healthEl = document.getElementById('health');
    const pairOut = document.getElementById('pair-out');
    const teamOut = document.getElementById('team-out');

    function runnerSnippet(team) {
      const token = team.joinToken || '(empty — local global team)';
      return [
        'BOTBOX_WORKER_URL=' + workerUrl,
        'BOTBOX_TEAM_ID=' + team.id,
        'BOTBOX_RUNNER_TOKEN=' + token,
      ].join('\\n');
    }

    async function refreshHealth() {
      try {
        const res = await fetch(workerUrl + '/v1/health');
        const data = await res.json();
        healthEl.innerHTML = res.ok
          ? '<span class="ok">Worker healthy</span> · ' + (data.env || 'dev')
          : '<span class="bad">Worker unhealthy</span>';
      } catch (err) {
        healthEl.innerHTML = '<span class="bad">Worker unreachable</span> · ' + workerUrl;
      }
    }

    async function refreshTeams() {
      try {
        const res = await fetch(workerUrl + '/v1/teams');
        const data = await res.json();
        const items = data.items || [];
        teamOut.replaceChildren();
        if (!items.length) {
          teamOut.textContent = 'No teams.';
          return;
        }
        for (const team of items) {
          const block = document.createElement('pre');
          block.textContent = '# ' + team.label + ' (' + team.id + ')\\n' + runnerSnippet(team);
          teamOut.appendChild(block);
          if (team.id !== 'global') {
            const del = document.createElement('button');
            del.className = 'secondary';
            del.textContent = 'Delete ' + team.label;
            del.onclick = async () => {
              const gone = await fetch(workerUrl + '/v1/teams/' + encodeURIComponent(team.id), {
                method: 'DELETE',
              });
              if (!gone.ok) {
                teamOut.textContent = 'Failed to delete ' + team.id + ': ' + gone.status;
                return;
              }
              await refreshTeams();
            };
            teamOut.appendChild(del);
          }
        }
      } catch (err) {
        teamOut.textContent = 'Failed to load teams: ' + err;
      }
    }

    document.getElementById('pair').onclick = async () => {
      const res = await fetch(workerUrl + '/v1/pair', { method: 'POST' });
      const data = await res.json();
      pairOut.textContent = JSON.stringify(data, null, 2);
    };

    document.getElementById('team-create').onclick = async () => {
      const label = document.getElementById('team-label').value.trim();
      if (!label) {
        teamOut.textContent = 'Enter a team label first.';
        return;
      }
      const res = await fetch(workerUrl + '/v1/teams', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label }),
      });
      const data = await res.json();
      if (!res.ok) {
        teamOut.textContent = JSON.stringify(data, null, 2);
        return;
      }
      teamOut.textContent = 'Created ' + data.label + '\\n\\n' + runnerSnippet(data);
      document.getElementById('team-label').value = '';
    };

    document.getElementById('team-refresh').onclick = () => refreshTeams();
    refreshHealth();
    refreshTeams();
    setInterval(refreshHealth, 5000);
  </script>
</body>
</html>`;

Bun.serve({
  port,
  fetch() {
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
});

console.log(`[botbox-web] pairing UI on http://127.0.0.1:${port}`);
console.log(`[botbox-web] worker: ${workerUrl}`);
