import type { CheckMindMode, OwnAiCheckStart } from "../../core/api";
import { heardOwnAiStart, ownAiHydrationWatermark, useAgentAsked } from "./askedAgent";
import { askFirstAgent, noModel } from "./askYourAi";
import { checkSentences, useChecks } from "./checks";
import { core } from "./core";
import { shownClaims } from "./editor/claimChecks";
import { setBackgroundCheckRunning, setOwnAiProblemReporter } from "./editor/followClaimCheck";
import { mindEditor } from "./editor/openEditors";
import { editorDoc } from "./editor/proposalReview";
import { openColumnAt, selectConversation, setSelectedPairingForMind } from "./noteConversations";
import { useAppStore } from "./store";

setBackgroundCheckRunning((mindId) => {
  if (!noModel()) return false;
  const entry = useAgentAsked.getState().byKey[`mind:${mindId}`];
  return entry?.background === true && entry.state === "working";
});

setOwnAiProblemReporter((mindId, problem) => {
  heardOwnAiStart(mindId, {
    kind: "problem",
    pairing: problem.pairing,
    problem: problem.problem,
    ...(problem.versions && { versions: problem.versions }),
  });
});

async function recheckAddedOnOwnAi(mindId: string): Promise<boolean> {
  const editor = mindEditor(mindId);
  const doc = editor && editorDoc(editor);
  if (!editor || editor.isDestroyed || !doc) return false;
  const added = await core.documentsAddedSinceChecks(mindId);
  const ids = new Set(added.map((each) => each.checkId));
  if (ids.size === 0) return false;
  const scoped = shownClaims(editor.state).filter(
    (each) => ids.has(each.check.id) && !each.check.scope.widened,
  );
  const hasWidened = shownClaims(editor.state).some(
    (each) => ids.has(each.check.id) && each.check.scope.widened,
  );
  if (scoped.length === 0 && !hasWidened) return false;
  if (scoped.length > 0) {
    await checkSentences(editor, mindId, doc, "check-against-documents", {
      ranges: scoped.map(({ from, to }) => ({ from, to })),
      allDocuments: false,
    });
  }
  if (hasWidened && !editor.isDestroyed && !useChecks.getState().problems[mindId]) {
    const widened = shownClaims(editor.state).filter(
      (each) => ids.has(each.check.id) && each.check.scope.widened,
    );
    if (widened.length > 0) {
      await checkSentences(editor, mindId, doc, "check-against-documents", {
        ranges: widened.map(({ from, to }) => ({ from, to })),
        allDocuments: true,
      });
    }
  }
  return true;
}

/** A Check asked in the Note's conversation (#4343) shows its request there, as a typed one does. */
function showInConversation(mindId: string, start: OwnAiCheckStart): void {
  if (start.kind !== "started" || !start.conversationId || !start.turnId) return;
  setSelectedPairingForMind(mindId, start.pairing.id);
  selectConversation(start.pairing.id, start.conversationId);
  openColumnAt(start.turnId);
}

/**
 * A Check with no model set up goes to the User's own AI at once (#3587): in the background where
 * their command-line AI can run it (#3606), else by the link. Whether it went.
 */
export async function askToCheck(
  mindId: string,
  mode?: CheckMindMode,
  allDocuments = false,
  figureIds?: string[],
): Promise<boolean> {
  try {
    if (mode === "added" && !allDocuments && (await recheckAddedOnOwnAi(mindId))) return true;
    const since = ownAiHydrationWatermark();
    const start = await core.checkItem({
      item: { kind: "note", mindId },
      ...(mode === "all" && { again: true }),
      ...(allDocuments && { allDocuments: true }),
      ...(figureIds && { figureIds }),
    });
    if (start.kind === "own-ai" && heardOwnAiStart(mindId, start.start, since)) {
      showInConversation(mindId, start.start);
      return true;
    }
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  }
  return (await askFirstAgent(mindId, { kind: "check" })) === "asked";
}
