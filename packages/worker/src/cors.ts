/** Pairing UI on :8788 is a different origin from the worker on :8787. */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const octets = match.slice(1, 5).map((part) => Number(part));
  const [a, b] = octets;
  if (octets.some((octet) => octet > 255) || a === undefined || b === undefined) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isLoopbackOrPrivateLanHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.startsWith("169.254.") || host === "0.0.0.0") return false;
  return isPrivateIpv4(host);
}

export function allowedCorsOrigin(origin: string | null): string | null {
  if (!origin) return null;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  if (!isLoopbackOrPrivateLanHost(parsed.hostname)) return null;
  return parsed.origin;
}

export function applyCors(request: Request, response: Response): Response {
  const origin = allowedCorsOrigin(request.headers.get("Origin"));
  if (!origin) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  headers.set("Access-Control-Allow-Headers", "content-type, authorization");
  headers.set("Vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
