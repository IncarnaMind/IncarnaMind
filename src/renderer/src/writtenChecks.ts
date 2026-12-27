import { hydrateOwnAiChecks, installAskedAgent, ownAiHydrationWatermark } from "./askedAgent";
import { heardCheckRunning, hydrateRunningChecks } from "./checks";
import { core } from "./core";
import { installEarlyChecks } from "./earlyChecks";
import { logCaught } from "./errorLog";
import { installFilesClearNotice } from "./filesClearNotice";
import { installKeptPlanLimits } from "./keptPlanLimits";

let checksInstalled = false;

export function installWrittenChecks(): void {
  if (checksInstalled) return;
  checksInstalled = true;
  core.on("check.running", heardCheckRunning);
  installEarlyChecks();
  installAskedAgent();
  installKeptPlanLimits();
  installFilesClearNotice();
  const since = ownAiHydrationWatermark();
  void core
    .listRunningChecks()
    .then(({ builtIn, ownAi }) => {
      hydrateRunningChecks(builtIn);
      hydrateOwnAiChecks(ownAi, since);
    })
    .catch(logCaught);
}
