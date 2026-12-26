import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "bot-box-worker",
    compatibilityDate: "2025-05-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    env: {
      BOTBOX_ENV: bindings.text("dev"),
      DB: bindings.d1({
        name: "bot-box",
        id: "00000000-0000-0000-0000-000000000001",
      }),
      SESSION_HUB: bindings.durableObject({
        worker: "bot-box-worker",
        exportName: "SessionHub",
      }),
    },
    exports: {
      SessionHub: exports.durableObject({
        storage: "legacy-kv",
      }),
    },
  },
});
