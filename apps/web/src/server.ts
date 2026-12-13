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
    body { margin: 0; background: #0f1115; color: #e8eaed; min-height: 100vh; display: grid; place-items: center; }
    main { width: min(420px, 92vw); display: grid; gap: 1rem; }
    h1 { font-size: 1.4rem; margin: 0; letter-spacing: -0.02em; }
    p { margin: 0; color: #9aa0a6; line-height: 1.45; }
    button { background: #8ab4f8; color: #0f1115; border: 0; border-radius: 8px; padding: 0.7rem 1rem; font-weight: 600; cursor: pointer; }
    code, pre { background: #1a1d24; border-radius: 8px; padding: 0.75rem 1rem; display: block; }
    .ok { color: #81c995; }
    .bad { color: #f28b82; }
  </style>
</head>
<body>
  <main>
    <h1>Bot-Box</h1>
    <p>Pair a device with the worker. This page is pairing and health only — chat stays in the Rune client.</p>
    <div id="health">Checking worker…</div>
    <button id="pair">Create pairing code</button>
    <pre id="out">No pairing code yet.</pre>
  </main>
  <script>
    const workerUrl = ${JSON.stringify(workerUrl)};
    const healthEl = document.getElementById('health');
    const out = document.getElementById('out');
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
    document.getElementById('pair').onclick = async () => {
      const res = await fetch(workerUrl + '/v1/pair', { method: 'POST' });
      const data = await res.json();
      out.textContent = JSON.stringify(data, null, 2);
    };
    refreshHealth();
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
