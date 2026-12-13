import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isAllowedCloudBaseUrl,
  isBotBoxEvent,
  isCloudProviderSecretName,
  isCreateProviderProfileRequest,
  PROVIDER_PRESETS,
  getPreset,
} from "../src/index.ts";

const fixturesDir = join(import.meta.dir, "..", "fixtures");

describe("fixtures", () => {
  test("every fixture parses as a BotBoxEvent", () => {
    const files = readdirSync(fixturesDir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const file of files) {
      const raw = JSON.parse(readFileSync(join(fixturesDir, file), "utf8"));
      expect(isBotBoxEvent(raw)).toBe(true);
    }
  });
});

describe("presets", () => {
  test("includes openai, kilo, gemini, xai, opencode-local, cli-local, acp-local, custom", () => {
    const ids = PROVIDER_PRESETS.map((p) => p.id);
    for (const id of [
      "openai",
      "kilo",
      "gemini",
      "xai",
      "opencode-local",
      "cli-local",
      "acp-local",
      "custom",
    ] as const) {
      expect(ids).toContain(id);
      expect(
        getPreset(id).secretName !== undefined ||
          id === "custom" ||
          id === "cli-local" ||
          id === "acp-local",
      ).toBe(true);
    }
  });

  test("opencode-local, cli-local, and acp-local prefer runner route", () => {
    expect(getPreset("opencode-local").preferredRoute).toBe("runner");
    expect(getPreset("opencode-local").driver).toBe("opencode-workspace");
    expect(getPreset("cli-local").preferredRoute).toBe("runner");
    expect(getPreset("cli-local").driver).toBe("cli-process");
    expect(getPreset("acp-local").preferredRoute).toBe("runner");
    expect(getPreset("acp-local").driver).toBe("acp");
    expect(getPreset("openai").driver).toBe("openai-compatible");
  });

  test("create provider profile accepts custom secret name only", () => {
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "https://llm.example.com/v1",
        model: "demo-model",
        secretName: "CUSTOM_API_KEY",
      }),
    ).toBe(true);
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "https://llm.example.com/v1",
        model: "demo-model",
        secretName: "CUSTOM_API_KEY",
        apiKey: "sk-secret-value",
      }),
    ).toBe(false);
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "https://llm.example.com/v1",
        model: "demo-model",
        secretName: "not-a-secret-name",
      }),
    ).toBe(false);
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "https://llm.example.com/v1",
        model: "demo-model",
        secretName: "RUNNER_TOKEN",
      }),
    ).toBe(false);
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "http://evil.example/v1",
        model: "demo-model",
        secretName: "CUSTOM_API_KEY",
      }),
    ).toBe(false);
    expect(
      isCreateProviderProfileRequest({
        presetId: "custom",
        baseUrl: "http://127.0.0.1:4096/v1",
        model: "demo-model",
        secretName: "CUSTOM_API_KEY",
      }),
    ).toBe(true);
  });

  test("cloud secret allowlist and base URL guard", () => {
    expect(isCloudProviderSecretName("CUSTOM_API_KEY")).toBe(true);
    expect(isCloudProviderSecretName("OPENAI_API_KEY")).toBe(true);
    expect(isCloudProviderSecretName("RUNNER_TOKEN")).toBe(false);
    expect(isCloudProviderSecretName("OPENROUTER_API_KEY")).toBe(false);
    expect(isAllowedCloudBaseUrl("https://llm.example.com/v1")).toBe(true);
    expect(isAllowedCloudBaseUrl("http://127.0.0.1:4096/v1")).toBe(true);
    expect(isAllowedCloudBaseUrl("http://192.168.1.10/v1")).toBe(true);
    expect(isAllowedCloudBaseUrl("http://evil.example/v1")).toBe(false);
    expect(isAllowedCloudBaseUrl("http://169.254.169.254/")).toBe(false);
    expect(isAllowedCloudBaseUrl("https://user:pass@llm.example.com/v1")).toBe(false);
  });
});
