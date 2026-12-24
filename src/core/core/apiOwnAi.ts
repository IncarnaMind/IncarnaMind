import { NOTE_CONVERSATION_CLIENTS } from "../agents/clients";
import { isValidNoteAnswerInput } from "../agents/noteAskOptions";
import { probeOwnAiRunsHere } from "../agents/ownAiPreflight";
import { NOTE_MODES } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import type { Stage36 } from "./setupFinalWiring";
import type { Core } from "./types";

export function apiOwnAi(
  ctx: Stage36,
): Pick<
  Core,
  | "askInNote"
  | "typedInNote"
  | "stopInNote"
  | "discardInNote"
  | "restoreDiscardedInNote"
  | "sendNowInNote"
  | "editHeldInNote"
  | "answerInNote"
  | "noteTurnNow"
  | "noteRunningTurns"
  | "noteUnseenTurns"
  | "markNoteTurnsSeen"
  | "noteDrafts"
  | "noteConversation"
  | "noteTurnsForMind"
  | "noteConversations"
  | "latestNoteConversation"
  | "noteActiveConversations"
  | "selectNoteConversation"
  | "renameNoteConversation"
  | "deleteNoteConversation"
  | "noteModels"
  | "chooseNoteModel"
  | "chooseNoteMode"
  | "ownAiRunsHere"
  | "frontAgent"
> {
  const { adapters, agentAsk, everInstalledOwnAi, late, libraryCopies, ownAiConversations } = ctx;
  return {
    askInNote: (input) => late.acpNarrowChecks?.ask(input) ?? ownAiConversations.ask(input),
    typedInNote: (input) => ownAiConversations.typed(input),
    stopInNote: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.stop(conversationId);
    },
    discardInNote: async (conversationId, turnId) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.discard(conversationId, turnId);
    },
    restoreDiscardedInNote: async (conversationId, turnId, restore) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string") {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      return ownAiConversations.restoreDiscarded(conversationId, turnId, restore);
    },
    sendNowInNote: async (conversationId, turnId) => {
      if (typeof conversationId !== "string" || typeof turnId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.sendNow(conversationId, turnId);
    },
    editHeldInNote: async (input) => {
      const edit: unknown = isRecord(input) ? input.edit : null;
      if (
        !isRecord(input) ||
        typeof input.conversationId !== "string" ||
        typeof input.turnId !== "string" ||
        typeof input.clientId !== "string" ||
        input.clientId === "" ||
        !isRecord(edit) ||
        !(
          edit.kind === "open" ||
          edit.kind === "cancel" ||
          (edit.kind === "save" && typeof edit.words === "string")
        )
      )
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.editHeld(input);
    },
    answerInNote: async (conversationId, questionId, answer) => {
      if (!isValidNoteAnswerInput(conversationId, questionId, answer))
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.answer(conversationId, questionId, answer);
    },
    noteTurnNow: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.now(conversationId);
    },
    noteRunningTurns: async () => ownAiConversations.runningTurns(),
    noteUnseenTurns: async () => ownAiConversations.unseenTurns(),
    markNoteTurnsSeen: async (target) => {
      if (
        !isRecord(target) ||
        (target.mindId !== undefined && typeof target.mindId !== "string") ||
        (target.turnId !== undefined && typeof target.turnId !== "string") ||
        (target.conversationId !== undefined && typeof target.conversationId !== "string") ||
        (!target.mindId && !target.turnId && !target.conversationId)
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiConversations.markSeen(target);
    },
    noteDrafts: async () => ownAiConversations.noteDrafts(),
    noteConversation: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.turns(conversationId);
    },
    noteTurnsForMind: async (mindId) => {
      if (typeof mindId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.turnsForMind(mindId);
    },
    noteConversations: async () => ownAiConversations.list(),
    latestNoteConversation: async (mindId, pairingId) => {
      if (typeof mindId !== "string" || (pairingId !== undefined && typeof pairingId !== "string"))
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      return ownAiConversations.latestFor(mindId, pairingId);
    },
    noteActiveConversations: async () => ownAiConversations.activeByPairing(),
    selectNoteConversation: async (pairingId, conversationId) => {
      if (
        typeof pairingId !== "string" ||
        pairingId === "" ||
        (conversationId !== null && typeof conversationId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      ownAiConversations.selectActive(pairingId, conversationId);
    },
    renameNoteConversation: async (conversationId, title) => {
      if (typeof conversationId !== "string" || typeof title !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      ownAiConversations.rename(conversationId, title);
    },
    deleteNoteConversation: async (conversationId) => {
      if (typeof conversationId !== "string")
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      await ownAiConversations.remove(conversationId);
      libraryCopies.deletedForGood();
    },
    noteModels: async (mindId, conversationId, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== undefined &&
          conversationId !== null &&
          typeof conversationId !== "string") ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      const { models, ...rest } = await ownAiConversations.models(
        mindId,
        conversationId,
        pairingId,
      );
      return { models: [...models], ...rest };
    },
    chooseNoteModel: async (mindId, conversationId, model, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== null && typeof conversationId !== "string") ||
        (model !== null && typeof model !== "string") ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      await ownAiConversations.chooseModel(mindId, conversationId, model, pairingId);
    },
    chooseNoteMode: async (mindId, conversationId, mode, pairingId) => {
      if (
        typeof mindId !== "string" ||
        (conversationId !== null && typeof conversationId !== "string") ||
        (mode !== null && !(NOTE_MODES as readonly string[]).includes(mode)) ||
        (pairingId !== undefined && pairingId !== null && typeof pairingId !== "string")
      ) {
        throw new InvalidInputError({ key: "error.agent.askRequest" });
      }
      await ownAiConversations.chooseMode(mindId, conversationId, mode, pairingId);
    },
    ownAiRunsHere: () =>
      probeOwnAiRunsHere(adapters.ownAi, NOTE_CONVERSATION_CLIENTS, everInstalledOwnAi),
    frontAgent: (pairingId) => agentAsk.front(pairingId),
  };
}
