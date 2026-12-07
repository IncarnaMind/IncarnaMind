import type { Executor, Logger } from "../core/adapters";
import type { SandboxProblem } from "../core/api";
import type { OsSandbox } from "./sandbox";

/**
 * Defers loading the OS sandbox runtime until the first Skill script runs (#4226).
 * Concurrent first calls share one load promise so no script can start before the sandbox is in
 * place, and if loading fails or the sandbox is unavailable, the run fails closed.
 */
export function createLazyOsExecutor(
  load: () => Promise<OsSandbox>,
  build: (sandbox: Extract<OsSandbox, { available: true }>) => Executor,
): Executor {
  let loaded: Promise<Executor> | null = null;
  const ready = (): Promise<Executor> => {
    if (!loaded) {
      loaded = load()
        .then((sandbox) => {
          if (!sandbox.available) {
            throw new Error(`OS sandbox unavailable: ${sandbox.reason}`);
          }
          return build(sandbox);
        })
        .catch((error) => {
          loaded = null;
          throw error;
        });
    }
    return loaded;
  };
  return {
    level: "os",
    async run(request) {
      return (await ready()).run(request);
    },
  };
}

/**
 * Chooses the OS sandbox executor: on macOS defers loading sandbox-runtime until the first Skill
 * script runs; elsewhere probes at startup so missing Linux packages surface in Settings.
 */
export async function resolveOsExecutor(options: {
  platform: NodeJS.Platform;
  log: Logger;
  load: () => Promise<OsSandbox>;
  build: (sandbox: Extract<OsSandbox, { available: true }>) => Executor;
}): Promise<{ executor?: Executor; problem?: SandboxProblem }> {
  const { platform, log, load, build } = options;
  if (platform === "darwin") {
    log.info("scripts.sandbox", { level: "os", lazy: true });
    return { executor: createLazyOsExecutor(load, build) };
  }
  try {
    const sandbox = await load();
    if (!sandbox.available) {
      log.info("scripts.sandbox", { level: "none", reason: sandbox.reason });
      return sandbox.problem ? { problem: sandbox.problem } : {};
    }
    log.info("scripts.sandbox", { level: "os" });
    return { executor: build(sandbox) };
  } catch (error) {
    log.error("scripts.sandbox", {
      level: "none",
      reason: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}
