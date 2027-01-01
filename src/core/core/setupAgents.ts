import { tmpdir } from "node:os";
import { join } from "node:path";
import { translate } from "../../shared/i18n";
import { silentLogger } from "../activityLog";
import { agentSocketPath, createAgents } from "../agents";
import { tellingOfPrograms } from "../agents/programsHere";
import { createAgentSetup } from "../agents/setup";
import { buildAgentAccess } from "./setupAgentAccess";
import type { Stage30 } from "./setupAgentPrep";

export function setupAgents(ctx: Stage30) {
  const {
    adapters,
    bind,
    chat,
    consent,
    dataDir,
    db,
    embedding,
    events,
    home,
    late,
    now,
    outsideUsage,
    platform,
    recordFixAskLanded,
    secrets,
    settings,
    skillFiles,
    usageData,
  } = ctx;
  const agents = createAgents({
    offered: adapters.agents?.offered ?? true,
    log: adapters.log ?? silentLogger,
    db,
    now,
    clock: () => performance.now(),
    secrets,
    consent,
    readValue: (key) => settings.readDeviceValue(key),
    writeValue: (key, value) => settings.writeDeviceValue(key, value),
    sleep: ctx.sleep,
    localOnly: () => embedding.localOnly(),
    modelReady: async () => (await chat.readiness()).ready,
    socketPath:
      adapters.agents?.socketPath ??
      agentSocketPath(dataDir, process.platform, { runtimeDir: adapters.agents?.runtimeDir }),
    // Without a host's launcher there is no shim to start; tests and the evaluation give theirs.
    launcher: adapters.agents?.launcher ?? { command: process.execPath, args: [] },
    isHostedDescendant: adapters.agents?.isHostedDescendant,
    version: adapters.agents?.version ?? "0.0.0",
    access: buildAgentAccess(ctx),
    skillState: (client) => skillFiles.stateFor(client),
    changed: (value) => events.emit("agents.changed", value),
    called: (activity) => events.emit("agents.activity", activity),
    requested: (request) => events.emit("agents.request", request),
    askedCheckEnded: (end) => events.emit("agents.askedCheckEnded", end),
    outsideUsage,
    onHandedFile: (kind, from) =>
      usageData.record({ event: "file_handed_over", fields: { kind, from } }),
    onOutsideMindCheck: (fields) => usageData.record({ event: "check_run", fields }),
    onFixAskLanded: recordFixAskLanded,
    reportError: (error) => console.error(error),
  });
  bind({ agents });
  bind({
    agentsLocalModeChanged: async () => {
      agents.localModeChanged();
      if (embedding.localOnly()) {
        void late.ownAiConversations.closeWarm().catch((error: unknown) => console.error(error));
      }
    },
  });
  bind({ agentsModelChanged: (ready) => agents.modelChanged(ready) });
  bind({ agentsMindsChanged: () => agents.mindsChanged() });
  agents.start().catch((error: unknown) => console.error(error));
  // Setting IncarnaMind up in the User's agent, from Settings → AI.
  const agentSetup = createAgentSetup({
    agents,
    skills: skillFiles,
    home,
    applications:
      adapters.agents?.applications ??
      (platform === "darwin" ? ["/Applications", join(home, "Applications")] : []),
    commandFolders: async (options) => (await adapters.agents?.commandFolders?.(options)) ?? [],
    platform,
    tempDir: adapters.paths.tempDir ?? tmpdir(),
    shimScript: adapters.agents?.shimScript ?? null,
    version: adapters.agents?.version ?? "0.0.0",
    openLink: adapters.agents?.openLink ?? null,
    openPath: adapters.shell ? (path) => adapters.shell?.openPath(path) ?? Promise.resolve() : null,
    say: (key, params) => translate(settings.get().language, key, params),
    reportError: (error) => console.error(error),
  });
  if (adapters.agents?.offered ?? true) {
    agentSetup.refreshSkills().catch((error: unknown) => console.error(error));
  }
  const ownAi =
    adapters.ownAi &&
    tellingOfPrograms(adapters.ownAi, () => events.emit("agents.changed", agents.settings()));
  return { adapters: { ...adapters, ...(ownAi && { ownAi }) }, agentSetup, agents };
}

export type Stage31 = Stage30 & ReturnType<typeof setupAgents>;
