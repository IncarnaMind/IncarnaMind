import type { Editor } from "@tiptap/core";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type {
  AgentPairing,
  CitationAttributes,
  CitedOrigin,
  TranscriptSpeakers,
} from "../../core/api";
import { canShowPassage } from "../../core/checkRecord/wallGate";
import { updateCitationRequestWords } from "../../shared/fixRequest";
import { formatLocation } from "../../shared/locations";
import { askFirstAgent, noModel } from "./askYourAi";
import { mindTextLanguageOf } from "./citationFormatting";
import {
  citationQuoteGone,
  citationUpdateKey,
  finishCitationUpdate,
  type OwnAiCitationUpdate,
  ownAiUpdateOf,
  startCitationUpdate,
  TURN_APPLY_WAIT_MS,
  useCitationUpdating,
  waitForNoteTurn,
  waitWithin,
} from "./citationUpdateState";
import { sentenceForUpdate } from "./editor/citationSentence";
import { asOneStep, offerEditorUndo } from "./editor/editorUndo";
import { noteBusy, requestEdit, useEdits } from "./editWithAi";
import { checksHandedFile } from "./handedFiles";
import { groupsMerged } from "./layoutSlice";
import { openCited } from "./openCited";
import {
  askInNote,
  backgroundAgentNow,
  type EndedNoteTurn,
  type NoteAsked,
  noteAskShownNow,
  setColumnOpen,
  turnApplied,
  useNoteAsks,
} from "./ownAiInNote";
import { useAppStore } from "./store";
import { useUndo } from "./undo";
import { rendererAgentReach, rendererWallGate } from "./walls";

export {
  citationQuoteGone,
  citationUpdateKey,
  type OwnAiCitationUpdate,
  ownAiUpdateOf,
  useCitationUpdating,
};

/** Opens the Citation's updated Document version beside the Note (`stay: true`). */
export function openUpdatedCitationTarget(input: {
  attributes: CitationAttributes;
  newVersion: Partial<CitationAttributes> | null;
  documentId: string;
  lookedAt: string | null;
  origin: CitedOrigin;
  number: number;
  from: string | undefined;
  speakers: TranscriptSpeakers | null;
  t: Parameters<typeof formatLocation>[1];
  /**
   * Whether the Citation's mark goes beside the new words: only once the Citation is on them. A
   * rewrite asked of the User's AI may end with no Citation there at all (#4392).
   */
  marked: boolean;
}): void {
  const { attributes, newVersion, documentId, lookedAt, origin, from, speakers, t, marked } = input;
  const mark = marked ? { number: input.number } : {};
  const shared = { origin, from, keep: true, stay: true, ...mark };
  if (newVersion) {
    const moved = { ...attributes, ...newVersion, documentId };
    const where = marked ? moved.location : undefined;
    openCited(moved, {
      ...shared,
      check: moved.check,
      withQuote: true,
      label: where ? formatLocation(where, t, { speakers }) : null,
    });
    return;
  }
  openCited(
    { ...attributes, documentId, contentHash: lookedAt },
    { ...shared, check: "found", withQuote: false },
  );
}

function visibleNewQuote(
  mindId: string,
  documentId: string,
  newQuote: string | null,
  agent?: Pick<AgentPairing, "folderIds">,
): string | null {
  if (!newQuote) return null;
  const store = useAppStore.getState();
  if (!store.library || !store.documents) return null;
  const folderId = store.minds?.find((each) => each.id === mindId)?.folderId ?? null;
  const reach = agent
    ? rendererAgentReach(store.library, store.documents, agent.folderIds)
    : undefined;
  const gate = rendererWallGate(store.library, store.documents, folderId, reach);
  if (gate.seesAllDocuments) return newQuote;
  return canShowPassage({ documentId }, gate) ? newQuote : null;
}

async function askOwnAiToUpdate({
  editor,
  mindId,
  range,
  ownAi,
  dismissCard,
  openNewVersion,
}: {
  editor: Editor;
  mindId: string;
  range: { from: number; to: number };
  ownAi: OwnAiCitationUpdate;
  dismissCard?: () => void;
  openNewVersion?: () => void;
}): Promise<boolean> {
  const key = ownAi.updatingKey ?? null;
  const sentence = editor.state.doc
    .textBetween(range.from, range.to, " ", "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?。，；：！？])/gu, "$1")
    .trim();
  if (sentence === "" || !startCitationUpdate(key)) return false;
  const inNote = noteAskShownNow(mindId) && !checksHandedFile(mindId);
  const target = inNote ? (backgroundAgentNow(mindId) ?? undefined) : undefined;
  const newQuote = visibleNewQuote(mindId, ownAi.documentId, ownAi.newQuote, target);
  const language = mindTextLanguageOf(editor.state);
  const words = updateCitationRequestWords(
    { sentence, documentName: ownAi.documentName, newQuote },
    language,
  );
  dismissCard?.();
  try {
    if (!inNote) {
      const went = await askFirstAgent(
        mindId,
        { kind: "question", text: words },
        { documentId: ownAi.documentId, reportNone: true },
      );
      if (went === "asked") openNewVersion?.();
      return went === "asked";
    }
    const asked: NoteAsked = {
      words,
      quote: "",
      selection: null,
      fixAsk: true,
      composed: {
        kind: "update-citation",
        sentence,
        documentName: ownAi.documentName,
        newQuote,
        language,
      },
      purpose: ownAi.target
        ? { kind: "update-citation", target: ownAi.target }
        : { kind: "update-citation" },
    };
    let turn: { conversationId: string; turnId: string; queued: boolean } | null = null;
    const went = await askInNote(mindId, asked, {
      ...(target?.id !== undefined && { pairingId: target.id }),
      onTurn: (info) => {
        turn = {
          conversationId: info.conversationId,
          turnId: info.turnId,
          queued: info.status === "queued",
        };
      },
    });
    if (went === "link") {
      const linked = await askFirstAgent(
        mindId,
        { kind: "question", text: words },
        { documentId: ownAi.documentId, reportNone: true },
      );
      if (linked === "asked") openNewVersion?.();
      return linked === "asked";
    }
    if (went === "problem" || went === "kept-unsent") {
      useUndo.getState().tell({ says: (t) => t("citation.notUpdated") });
      return false;
    }
    if (went === "sent") setColumnOpen(true);
    if (went !== "started" && went !== "sent") return false;
    openNewVersion?.();
    if (!groupsMerged() && !editor.isDestroyed) editor.view.focus();
    const last = useNoteAsks.getState().lastByMind[mindId] ?? null;
    const tracked =
      turn ??
      (last ? { conversationId: last.conversationId, turnId: last.turnId, queued: false } : null);
    if (tracked) {
      const ended = await waitForNoteTurn<EndedNoteTurn>(
        useNoteAsks,
        tracked.conversationId,
        tracked.turnId,
        tracked.queued,
      );
      await waitWithin(turnApplied(tracked.turnId), TURN_APPLY_WAIT_MS);
      // ADR-0034: a valid rewrite committed before Stop stays applied with its Undo, so only report
      // "not updated" when nothing changed and nothing is waiting for review.
      if (ended.changed === 0 && !ended.waiting) {
        useUndo.getState().tell({ says: (t) => t("citation.notUpdated") });
      }
    }
    return true;
  } catch (error) {
    useAppStore.getState().reportError(error);
    return false;
  } finally {
    finishCitationUpdate(key);
  }
}

/**
 * Update the sentence… on a Citation (#99, #4285).
 *
 * When a profile has a built-in model, the Citation moves to the Document's new version and Edit
 * with AI brings the sentence in line with it. When no built-in model is set up, the rewrite is
 * asked of the User's own AI in the Note's conversation and the Citation stays in its re-check
 * state until the AI changes the sentence (or says plainly it was not updated if the request
 * fails, stops, or changes nothing). A quote that only moved switches directly with no AI.
 */
/** Whether Update on a Citation's card may be offered; never offered for changed words with no sentence (#4292). */
export function canUpdateCitedSentence(
  editor: Editor,
  mindId: string | null,
  pos: number | undefined,
  wordsChanged: boolean,
): boolean {
  if (!wordsChanged) return true;
  if (mindId === null || pos === undefined) return false;
  return sentenceForUpdate(editor.state.doc, pos) !== null;
}

export function followNewVersion({
  editor,
  mindId,
  range,
  wordsChanged,
  switchCitation,
  dismissCard,
  openNewVersion,
  ownAi,
}: {
  editor: Editor;
  mindId: string | null;
  range: { from: number; to: number } | null;
  wordsChanged: boolean;
  switchCitation(): void;
  dismissCard?(): void;
  openNewVersion?(): void;
  ownAi?: OwnAiCitationUpdate;
}): boolean {
  if (wordsChanged && (mindId === null || range === null)) return false;
  const asks = wordsChanged && mindId !== null && range !== null;
  if (asks && ownAi && noModel()) {
    void askOwnAiToUpdate({ editor, mindId, range, ownAi, dismissCard, openNewVersion });
    return true;
  }
  if (asks && useEdits.getState().pending[mindId]) {
    noteBusy(mindId);
    return false;
  }
  switchCitation();
  const doc = ySyncPluginKey.getState(editor.state)?.binding?.doc;
  if (asks && doc) void requestEdit(editor, mindId, doc, "follow-citation", undefined, range);
  return true;
}

/** Runs Update the sentence from a CitationView card press (#99, #4285). */
export function updateCitedSentence(input: {
  editor: Editor;
  mindId: string | null;
  pos: number | undefined;
  attributes: CitationAttributes;
  newVersion: Partial<CitationAttributes>;
  documentId: string;
  documentName: string;
  lookedAt: string | null;
  wordsChanged: boolean;
  origin: CitedOrigin;
  number: number;
  from: string | undefined;
  speakers: TranscriptSpeakers | null;
  t: Parameters<typeof formatLocation>[1];
  dismiss: () => void;
  updateAttributes: (attrs: Partial<CitationAttributes>) => void;
}): void {
  const { editor, mindId, pos, attributes, newVersion, documentId, documentName, lookedAt } = input;
  const sentence = pos === undefined ? null : sentenceForUpdate(editor.state.doc, pos);
  const openNewVersion = (marked: boolean) => openUpdatedCitationTarget({ ...input, marked });
  followNewVersion({
    editor,
    mindId,
    range: sentence,
    wordsChanged: input.wordsChanged,
    dismissCard: input.dismiss,
    openNewVersion: () => openNewVersion(false),
    ownAi: ownAiUpdateOf({
      editor,
      mindId,
      pos,
      attributes,
      documentId,
      documentName,
      newQuote: newVersion.quote ?? null,
      lookedAt,
    }),
    switchCitation: () => {
      input.dismiss();
      asOneStep(editor, () => input.updateAttributes(newVersion));
      offerEditorUndo(editor, (key) => key("citation.updated"));
      openNewVersion(true);
      const chain = editor.chain().focus();
      (sentence ? chain.setTextSelection(sentence) : chain).run();
    },
  });
}
