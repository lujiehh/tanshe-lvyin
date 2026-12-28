import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "tanshe-lvyin",
    compatibilityDate: "2026-12-29",
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
  },
});
