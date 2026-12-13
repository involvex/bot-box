/** OpenAI-compatible provider presets. Secrets are names only — never values. */

export type RouteMode = "cloud" | "runner";

export type ProviderPresetId =
  | "openai"
  | "kilo"
  | "gemini"
  | "xai"
  | "opencode-local"
  | "custom";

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
};

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    secretName: "OPENAI_API_KEY",
    preferredRoute: "cloud",
  },
  {
    id: "kilo",
    label: "Kilo Gateway",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4.6",
    secretName: "KILO_API_KEY",
    preferredRoute: "cloud",
  },
  {
    id: "gemini",
    label: "Gemini (OpenAI-compatible)",
    // Verify against current Google OpenAI-compat docs when wiring live calls.
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    secretName: "GEMINI_API_KEY",
    preferredRoute: "cloud",
  },
  {
    id: "xai",
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4",
    secretName: "XAI_API_KEY",
    preferredRoute: "cloud",
  },
  {
    id: "opencode-local",
    label: "OpenCode (local gateway)",
    baseUrl: "http://127.0.0.1:4096/v1",
    defaultModel: "",
    secretName: "OPENCODE_SERVER_PASSWORD",
    preferredRoute: "runner",
  },
  {
    id: "custom",
    label: "Custom OpenAI-compatible",
    baseUrl: "",
    defaultModel: "",
    secretName: "",
    preferredRoute: "cloud",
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
