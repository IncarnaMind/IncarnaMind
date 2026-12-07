import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { HOME_GUARD, nodeWorkers } from "../../vitest.config";
import { evalCache } from "../lib/cache";

/**
 * Large-Library search latency and retrieval recall benchmarks (#3989).
 * Neither `npm test` nor `npm run eval` runs these; invoke with:
 *   npx vitest run --config eval/retrieval/vitest.largeLibrary.config.ts
 */
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  plugins: [nodeWorkers()],
  test: {
    include: ["eval/retrieval/**/*.bench.ts"],
    environment: "node",
    setupFiles: [HOME_GUARD],
    env: { INCARNAMIND_EVAL_CACHE: evalCache() },
    fileParallelism: false,
    disableConsoleIntercept: true,
    reporters: [["default", { summary: false }]],
    testTimeout: 30 * 60_000,
  },
});
