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
        id: "46e826a6-4d08-473f-998a-20ea48671c2c",
      }),
      SESSION_HUB: bindings.durableObject({
        worker: "bot-box-worker",
        exportName: "SessionHub",
      }),
    },
    exports: {
      SessionHub: exports.durableObject({
        storage: "sqlite",
      }),
    },
  },
});
