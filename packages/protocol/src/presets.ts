/** OpenAI-compatible provider presets. Secrets are names only — never values. */

export type RouteMode = "cloud" | "runner";

/**
 * openai-compatible: chat completions.
 * opencode-workspace: OpenCode session API.
 * cli-process: runner spawns BOTBOX_CLI_PROVIDER (stdin JSON → stdout text).
 * acp: runner spawns BOTBOX_ACP_PROVIDER (stdio Agent Client Protocol).
 */
export type ProviderDriver = "openai-compatible" | "opencode-workspace" | "cli-process" | "acp";

export type ProviderPresetId =
  "openai" | "kilo" | "gemini" | "xai" | "opencode-local" | "cli-local" | "acp-local" | "custom";

export type ProviderPreset = {
  id: ProviderPresetId;
  label: string;
  /** Chat Completions root; empty for custom until the user sets one. */
  baseUrl: string;
  /** Default model id for this preset (may be empty for custom). */
  defaultModel: string;
  /** Env / worker secret name. Empty for custom until configured. */
  secretName: string;
  /** Preferred execution route for this preset. */
  preferredRoute: RouteMode;
  driver: ProviderDriver;
};

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    secretName: "OPENAI_API_KEY",
    preferredRoute: "cloud",
    driver: "openai-compatible",
  },
  {
    id: "kilo",
    label: "Kilo Gateway",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4.6",
    secretName: "KILO_API_KEY",
    preferredRoute: "cloud",
    driver: "openai-compatible",
  },
  {
    id: "gemini",
    label: "Gemini (OpenAI-compatible)",
    // Verify against current Google OpenAI-compat docs when wiring live calls.
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    secretName: "GEMINI_API_KEY",
    preferredRoute: "cloud",
    driver: "openai-compatible",
  },
  {
    id: "xai",
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4",
    secretName: "XAI_API_KEY",
    preferredRoute: "cloud",
    driver: "openai-compatible",
  },
  {
    id: "opencode-local",
    label: "OpenCode (workspace agent)",
    baseUrl: "http://127.0.0.1:4096/v1",
    defaultModel: "",
    secretName: "OPENCODE_SERVER_PASSWORD",
    preferredRoute: "runner",
    driver: "opencode-workspace",
  },
  {
    id: "cli-local",
    label: "Local CLI provider",
    baseUrl: "",
    defaultModel: "",
    /** No cloud secret; runner reads BOTBOX_CLI_PROVIDER (executable path). */
    secretName: "",
    preferredRoute: "runner",
    driver: "cli-process",
  },
  {
    id: "acp-local",
    label: "ACP agent",
    baseUrl: "",
    defaultModel: "",
    /** No cloud secret; runner reads BOTBOX_ACP_PROVIDER (executable path). */
    secretName: "",
    preferredRoute: "runner",
    driver: "acp",
  },
  {
    id: "custom",
    label: "Custom OpenAI-compatible",
    baseUrl: "",
    defaultModel: "",
    secretName: "",
    preferredRoute: "cloud",
    driver: "openai-compatible",
  },
] as const;

export function getPreset(id: ProviderPresetId): ProviderPreset {
  const preset = PROVIDER_PRESETS.find((p) => p.id === id);
  if (!preset) {
    throw new Error(`unknown provider preset: ${id}`);
  }
  return preset;
}

export type ProviderProfile = {
  id: string;
  presetId: ProviderPresetId;
  label: string;
  baseUrl: string;
  model: string;
  /** Secret name only; never the secret value. */
  secretName: string;
  route: RouteMode;
};

/** Create / upsert a provider profile. Secret name only — never a value. */
export type CreateProviderProfileRequest = {
  presetId: ProviderPresetId;
  /** Optional override; defaults to the preset label. */
  label?: string;
  /** Required for `custom`; other presets fall back to the preset base URL. */
  baseUrl?: string;
  /** Required for `custom`; other presets fall back to the preset default model. */
  model?: string;
  /** Env / worker secret name. Required for `custom` and cloud presets that need a key. */
  secretName?: string;
};

const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

const FORBIDDEN_SECRET_VALUE_KEYS = ["apiKey", "secret", "token", "value"] as const;

export function isProviderPresetId(value: unknown): value is ProviderPresetId {
  return (
    typeof value === "string" &&
    PROVIDER_PRESETS.some((preset) => preset.id === value)
  );
}

export function isSecretName(value: unknown): value is string {
  return typeof value === "string" && SECRET_NAME_RE.test(value);
}

export function isCreateProviderProfileRequest(
  value: unknown,
): value is CreateProviderProfileRequest {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  for (const key of FORBIDDEN_SECRET_VALUE_KEYS) {
    if (key in row) return false;
  }
  if (!isProviderPresetId(row.presetId)) return false;
  if (row.label !== undefined && typeof row.label !== "string") return false;
  if (row.baseUrl !== undefined && typeof row.baseUrl !== "string") return false;
  if (row.model !== undefined && typeof row.model !== "string") return false;
  if (row.secretName !== undefined && typeof row.secretName !== "string") return false;

  if (row.presetId === "custom") {
    if (typeof row.baseUrl !== "string" || row.baseUrl.trim().length === 0) return false;
    if (typeof row.model !== "string" || row.model.trim().length === 0) return false;
    if (!isSecretName(row.secretName)) return false;
    try {
      const parsed = new URL(row.baseUrl.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    } catch {
      return false;
    }
  } else if (row.secretName !== undefined && row.secretName !== "" && !isSecretName(row.secretName)) {
    return false;
  } else if (row.baseUrl !== undefined && row.baseUrl.trim().length > 0) {
    try {
      const parsed = new URL(row.baseUrl.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    } catch {
      return false;
    }
  }

  return true;
}
