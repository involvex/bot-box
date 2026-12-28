import {
  CLOUD_PROVIDER_SECRET_NAMES,
  isCloudProviderSecretName,
  type CloudProviderSecretName,
} from "@botbox/protocol";
import type { Env } from "./session-hub.ts";

const overlay = new Map<CloudProviderSecretName, string>();
let loadedFromHub = false;

export function resetSecretOverlay(): void {
  overlay.clear();
  loadedFromHub = false;
}

function envSecret(env: Env, name: CloudProviderSecretName): string | undefined {
  switch (name) {
    case "OPENAI_API_KEY":
      return env.OPENAI_API_KEY;
    case "KILO_API_KEY":
      return env.KILO_API_KEY;
    case "GEMINI_API_KEY":
      return env.GEMINI_API_KEY;
    case "XAI_API_KEY":
      return env.XAI_API_KEY;
    case "CUSTOM_API_KEY":
      return env.CUSTOM_API_KEY;
    default: {
      const _exhaustive: never = name;
      return _exhaustive;
    }
  }
}

function hubStub(env: Env) {
  const id = env.SESSION_HUB.idFromName("botbox-secrets");
  return env.SESSION_HUB.get(id);
}

async function loadOverlay(env: Env): Promise<void> {
  if (loadedFromHub) return;
  loadedFromHub = true;
  try {
    const res = await hubStub(env).fetch("https://hub/provider-secrets");
    const data = (await res.json()) as { values?: Record<string, unknown> };
    const values = data.values;
    if (!values || typeof values !== "object") return;
    for (const name of CLOUD_PROVIDER_SECRET_NAMES) {
      const value = values[name];
      if (typeof value === "string" && value.trim()) {
        overlay.set(name, value);
      }
    }
  } catch {
    /* hub optional in unit tests */
  }
}

export async function overlaySecret(env: Env, name: string): Promise<string | undefined> {
  if (!isCloudProviderSecretName(name)) return undefined;
  await loadOverlay(env);
  const stored = overlay.get(name);
  if (stored) return stored;
  return undefined;
}

export async function secretIsSet(env: Env, name: CloudProviderSecretName): Promise<boolean> {
  const overlayValue = await overlaySecret(env, name);
  if (overlayValue) return true;
  const fromEnv = envSecret(env, name);
  return Boolean(fromEnv && fromEnv.trim());
}

export async function listSecretStatus(
  env: Env,
): Promise<Array<{ name: CloudProviderSecretName; set: boolean }>> {
  const items: Array<{ name: CloudProviderSecretName; set: boolean }> = [];
  for (const name of CLOUD_PROVIDER_SECRET_NAMES) {
    items.push({ name, set: await secretIsSet(env, name) });
  }
  return items;
}

async function persistHub(env: Env, name: CloudProviderSecretName, value: string): Promise<void> {
  try {
    await hubStub(env).fetch("https://hub/provider-secrets", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, value }),
    });
  } catch {
    /* hub optional in unit tests */
  }
}

async function persistLocalEnv(
  env: Env,
  name: CloudProviderSecretName,
  value: string,
): Promise<void> {
  if ((env.BOTBOX_ENV ?? "dev") !== "dev") return;
  try {
    const fs = await import("node:fs/promises");
    const path = ".env";
    let text = "";
    try {
      text = await fs.readFile(path, "utf8");
    } catch {
      text = "";
    }
    const line = `${name}=${value}`;
    const pattern = new RegExp(`^${name}=.*$`, "m");
    const next = pattern.test(text)
      ? text.replace(pattern, line)
      : `${text.replace(/\s*$/, "")}${text.trim() ? "\n" : ""}${line}\n`;
    await fs.writeFile(path, next, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* local fs may be unavailable */
  }
}

export async function putSecret(
  env: Env,
  name: unknown,
  value: unknown,
): Promise<{ name: CloudProviderSecretName; set: true } | { error: string }> {
  if (!isCloudProviderSecretName(name)) {
    return { error: "rejected_secret" };
  }
  if (typeof value !== "string" || !value.trim()) {
    return { error: "invalid_secret" };
  }
  const trimmed = value.trim();
  overlay.set(name, trimmed);
  loadedFromHub = true;
  await persistHub(env, name, trimmed);
  await persistLocalEnv(env, name, trimmed);
  return { name, set: true };
}
