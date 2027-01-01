import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { nodeWorkers } from "./tests/setup/nodeWorkers";
import { BalancedShards } from "./tests/setup/shards";

export { nodeWorkers } from "./tests/setup/nodeWorkers";

const root = fileURLToPath(new URL(".", import.meta.url));

/**
 * Gives each test file a temporary HOME and refuses its writes under the real
 * one; the evaluation's configs use it too.
 */
export const HOME_GUARD = join(root, "tests/setup/home.ts");

/** Fails a test whose scripted model was asked a judge's question it had no reply for. */
const UNSCRIPTED_JUDGES = join(root, "tests/setup/judges.ts");

/** Gives a wait that names no limit the suite's, in place of Vitest's one second (#3000). */
const WAITS = join(root, "tests/setup/waits.ts");

export default defineConfig({
  plugins: [nodeWorkers()],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    setupFiles: [HOME_GUARD, UNSCRIPTED_JUDGES, WAITS],
    // Tests wait for states, not times: a limit only catches a hang. Vitest's 5 s default failed
    // tests that were merely slow on a loaded CI runner. Match `WAIT_LIMIT_MS` in tests/setup/waits.ts
    // for `expect.poll`, which does not go through `vi.waitFor` (#3000, #4159).
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 20_000 } },
    sequence: { sequencer: BalancedShards },
  },
});
