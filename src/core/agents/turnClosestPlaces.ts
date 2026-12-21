import type { NoteRequestPurpose, SearchScope } from "../api";
import { formatClosestPlacesLines } from "./closestPlaces";
import type { ClosestPlacesTurnHandle } from "./closestPlacesTurn";
import { wholeNoteCheckForTurn } from "./conversationFilesPrompt";
import type { ConversationFilesTurnHooks } from "./conversationFilesReply";
import { isAllDocumentsTurn } from "./conversationFilesSession";
import { looksLikeWholeNoteCheck } from "./noteRequestPrompt";

/** The places closest to one turn's request, searched beside its file layout and its program's start (#4854). */
export function createTurnClosestPlaces(
  filesHooks: ConversationFilesTurnHooks | undefined,
  conversationId: string,
  pairingId: string,
  mindId: string,
) {
  let handle: ClosestPlacesTurnHandle | undefined;
  const cancel = () => handle?.cancel();
  return {
    cancel,
    started: () => handle !== undefined,
    ready: () => Boolean(handle?.peekIfReady()),
    start(
      turn: {
        request: string;
        scope?: SearchScope;
        purpose?: NoteRequestPurpose;
        quote: string;
        selection: readonly unknown[] | null;
        reviseProposal?: unknown;
        composed?: { kind: string };
        narrow?: { allDocuments?: boolean };
        quoteCheck?: unknown;
      },
      sealedCheck: boolean,
      noteEmpty: boolean,
    ): void {
      cancel();
      const isCardFollowUp =
        turn.reviseProposal !== undefined || turn.composed?.kind === "card-followup";
      const quote = isCardFollowUp ? "" : turn.quote;
      handle = filesHooks?.startClosestPlaces?.({
        conversationId,
        pairingId,
        mindId,
        query: turn.request,
        scope: turn.scope,
        allDocuments: isAllDocumentsTurn(turn),
        purpose: turn.purpose,
        quote,
        hasSelection: !isCardFollowUp && turn.selection !== null && turn.selection.length > 0,
        hasNarrowCheck: Boolean(turn.narrow),
        hasQuoteCheck: Boolean(turn.quoteCheck),
        wholeNoteCheck:
          (quote === "" && looksLikeWholeNoteCheck(turn.request)) ||
          wholeNoteCheckForTurn(
            sealedCheck,
            noteEmpty,
            quote,
            turn.request,
            turn.purpose?.kind === "check",
          ),
      });
    },
    /** The request's files are laid out, or couldn't be: with none, no place is told. */
    laidOut(available: boolean): void {
      if (available) {
        handle?.layoutReady();
        return;
      }
      cancel();
      handle = undefined;
    },
    /** The lines for the request: read as it is sized, and taken as it is delivered (`record`). */
    lines(
      include: boolean | undefined,
      record: boolean | undefined,
      libraryDir: string | undefined,
    ): string[] | undefined {
      if (!include || !handle) return undefined;
      const result = record === true ? handle.takeIfReady() : handle.peekIfReady();
      return result ? formatClosestPlacesLines(result, libraryDir) : undefined;
    },
    /** Closes the search once the request is delivered, where it wasn't ready or didn't fit. */
    settle(ready: boolean, used: boolean): void {
      if (!ready) handle?.takeIfReady();
      else if (!used) cancel();
    },
  };
}
