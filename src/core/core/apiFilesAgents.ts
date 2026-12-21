import { createOwnProgramHandlers } from "../agents/customAcpCore";
import type { AgentOpened } from "../api";
import { InvalidInputError, NotFoundError } from "../errors";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiFilesAgents(
  ctx: Stage36,
): Pick<
  Core,
  | "takeLinked"
  | "openDocumentFile"
  | "openDocumentImage"
  | "readCellNumber"
  | "showLinked"
  | "openDocumentInApp"
  | "showDocumentInFolder"
  | "showSavedFile"
  | "openSavedFile"
  | "getAgents"
  | "setAgentsEnabled"
  | "connectAgent"
  | "updateAgent"
  | "disconnectAgent"
  | "replaceAgentSkill"
  | "agentNeedsRepair"
  | "repairAgent"
  | "listAgentClients"
  | "getClaudeCodeInstallAvailability"
  | "getClaudeCodeInstallState"
  | "installClaudeCode"
  | "openClaudeCodeSignIn"
  | "checkClaudeCodeAuth"
  | "cancelClaudeCodeInstall"
  | "resetClaudeCodeInstall"
  | "previewAgentSetup"
  | "setUpAgent"
  | "undoAgentSetup"
  | "copyAgentSetup"
  | "openAgentInstallAgain"
  | "listAgentsToAsk"
  | "listNoteAgents"
  | "askAgent"
  | "checkWithOwnAi"
  | "stopOwnAiCheck"
  | "listRunningChecks"
  | "checkReplyWithOwnAi"
  | "stopReplyCheck"
> &
  ReturnType<typeof createOwnProgramHandlers> {
  const {
    adapters,
    agentAsk,
    agentSetup,
    agents,
    checks,
    claudeCodeInstall,
    closingWork,
    dataFlowsChanged,
    documents,
    events,
    invalidateClientPreflight,
    late,
    linkedItem,
    outputs,
    ownAiChecks,
    ownAiConversations,
    recordAiConnected,
    replyToCheck,
    settings,
    stillSaved,
    viewing,
  } = ctx;
  let windowTookLinked = false;
  let heldLinked: AgentOpened["item"] | null = null;
  return {
    takeLinked: async () => {
      windowTookLinked = true;
      const item = heldLinked;
      heldLinked = null;
      return item;
    },
    openDocumentFile: async (documentId) => {
      const file = await documents.openFile(documentId);
      return { ...file, stream: viewing.watch(file.document.id, file.stream) };
    },
    openDocumentImage: (documentId, path) => documents.openImage(documentId, path),
    readCellNumber: (documentId, sheet, ref) => documents.cellNumber(documentId, sheet, ref),
    showLinked: (link) => {
      const item = linkedItem(link);
      if (item && windowTookLinked) events.emit("agents.opened", { item, front: true });
      else if (item) heldLinked = item;
      return item !== null;
    },
    openDocumentInApp: async (documentId) => {
      const address = documents.get(documentId).web?.address;
      if (address) return adapters.browser.open(address);
      const path = await documents.filePath(documentId);
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      await adapters.shell.openPath(path);
    },
    showDocumentInFolder: async (documentId) => {
      const path = await documents.filePath(documentId);
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      adapters.shell.showItemInFolder(path);
    },
    showSavedFile: async (path) => {
      if (!outputs.saved(path)) throw new NotFoundError({ key: "error.files.notSaved.show" });
      if (!adapters.shell) throw new Error("This copy of IncarnaMind can't show files.");
      // The system shows nothing for a file that is gone, and says so in its own words when opening one.
      await stillSaved(path);
      adapters.shell.showItemInFolder(path);
    },
    openSavedFile: async (path) => {
      if (!outputs.saved(path)) throw new NotFoundError({ key: "error.files.notSaved.open" });
      if (!adapters.shell)
        throw new Error("This copy of IncarnaMind can't open files in other apps.");
      await stillSaved(path);
      await adapters.shell.openPath(path);
    },
    getAgents: async () => agents.settings(),
    setAgentsEnabled: (enabled) => closingWork.track(agents.setEnabled(enabled)),
    ...createOwnProgramHandlers({
      runner: adapters.ownAi,
      settings,
      agents,
      ownAiConversations,
      invalidateClientPreflight,
      recordAiConnected,
      dataFlowsChanged,
    }),
    connectAgent: async (input) => {
      const connected = await agents.connect(input);
      invalidateClientPreflight(connected.pairing.client);
      recordAiConnected(connected.pairing.client);
      return connected;
    },
    updateAgent: async (pairingId, input) => {
      const updated = await agents.update(pairingId, input);
      invalidateClientPreflight(updated.client);
      return updated;
    },
    disconnectAgent: (pairingId) => agentSetup.disconnect(pairingId),
    replaceAgentSkill: (pairingId) => agentSetup.replaceSkill(pairingId),
    agentNeedsRepair: (pairingId) => agentSetup.needsRepair(pairingId),
    repairAgent: (pairingId) => agentSetup.repair(pairingId),
    listAgentClients: async () => {
      const listed = await agentSetup.clients();
      const hasBinary =
        adapters.claudeCodeInstaller !== undefined &&
        (await adapters.claudeCodeInstaller.findBinary()) !== null;
      const checkBlocked = adapters.ownAi?.sealedCheckBlocked;
      const qwenBlocked = checkBlocked ? await checkBlocked("qwen-code") : null;
      const marked = listed.map((client) => {
        if (client.id === "claude-code" && hasBinary) {
          return { ...client, installed: true, noteConversationReady: true };
        }
        if (client.id === "qwen-code" && qwenBlocked !== null) {
          return { ...client, sealedCheckBlocked: qwenBlocked };
        }
        return client;
      });
      return [
        ...marked.filter((each) => each.installed),
        ...marked.filter((each) => !each.installed),
      ];
    },
    getClaudeCodeInstallAvailability: () => claudeCodeInstall.availability(),
    getClaudeCodeInstallState: async () => claudeCodeInstall.state(),
    installClaudeCode: () => claudeCodeInstall.install(),
    openClaudeCodeSignIn: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      return claudeCodeInstall.openSignIn();
    },
    checkClaudeCodeAuth: () => {
      ownAiConversations.invalidatePreflight("claude-code");
      return claudeCodeInstall.checkAuth();
    },
    cancelClaudeCodeInstall: () => claudeCodeInstall.cancel(),
    resetClaudeCodeInstall: () => claudeCodeInstall.reset(),
    previewAgentSetup: async (client) => agentSetup.preview(client),
    setUpAgent: async (input) => {
      const before = new Set(agents.settings().pairings.map((each) => each.id));
      const out = await agentSetup.setUp(input);
      invalidateClientPreflight(out.pairing.client);
      if (!before.has(out.pairing.id)) recordAiConnected(out.pairing.client);
      return out;
    },
    undoAgentSetup: (pairingId) => agentSetup.undo(pairingId),
    copyAgentSetup: (pairingId) => agentSetup.settingsFor(pairingId),
    openAgentInstallAgain: (pairingId) => agentSetup.openInstallAgain(pairingId),
    listAgentsToAsk: async (mindId, documentId) =>
      agents.askable(typeof mindId === "string" && mindId !== "" ? mindId : null, documentId),
    listNoteAgents: async (mindId) =>
      ownAiConversations.hostedCandidates(
        typeof mindId === "string" && mindId !== "" ? mindId : null,
      ),
    askAgent: (input) => agentAsk.ask(input),
    checkWithOwnAi(mindId, pairingId) {
      if (
        typeof mindId !== "string" ||
        (pairingId !== undefined && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiChecks.check(mindId, pairingId);
    },
    stopOwnAiCheck: async (mindId) => ownAiChecks.stop(mindId),
    listRunningChecks: async () => ({
      builtIn: checks.runningChecks(),
      ownAi: [...ownAiChecks.runningChecks(), ...(late.acpNarrowChecks?.runningWhole() ?? [])],
    }),
    async checkReplyWithOwnAi(turnId, pairingId) {
      if (
        typeof turnId !== "string" ||
        turnId === "" ||
        (pairingId !== undefined && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiChecks.checkReply(replyToCheck(turnId), pairingId);
    },
    stopReplyCheck: async (turnId) => {
      if (typeof turnId !== "string" || turnId === "") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiChecks.stopReply(turnId);
    },
  };
}
