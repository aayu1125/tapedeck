import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@tapedeck/core": src("./packages/core/src/index.ts"),
      "@tapedeck/sdk": src("./packages/sdk/src/index.ts"),
      "@tapedeck/cli": src("./packages/cli/src/index.ts"),
      "@tapedeck/server": src("./apps/server/src/index.ts"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "test/**/*.test.ts"],
    testTimeout: 20000,
    pool: "forks",
  },
});
