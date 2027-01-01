import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { SearchScope } from "../../../../core/api";
import { MAX_NOTE_ASK_CHARS } from "../../../../shared/noteAsk";
import { hasSearchScope, NO_SCOPE } from "../../../../shared/searchScope";
import { cantReadWordingFor } from "../../askNoneNotice";
import { clearFieldUndoPending, markFieldUndoPending } from "../../commands/edit";
import { core } from "../../core";
import { useLanguage, useT } from "../../i18n";
import { noteScopeOutsideOf } from "../../noteScopeNotice";
import { useBackgroundAgent } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { type AllScopeFallback, NoteScopeChip } from "../AskScopeChips";
import { AskArrowIcon, MindLineIcon, RemoveIcon, StopLineIcon } from "../icons";
import { ProblemLine, ProblemMark } from "../ProblemLine";
import { TypingTextarea } from "../TypingTextarea";
import { NoteAgentChoice } from "./NoteAgentChoice";
import { NoteModeChoice } from "./NoteModeChoice";
import { NoteModelChoice } from "./NoteModelChoice";
import { useNoteAskUnderFit } from "./noteAskUnderFit";

/**
 * Whether the input had the focus, and where its caret was, when it last left its place;
 * `composed`: it left while the IME was composing, so its words went back to these, before it.
 */
export interface InputCarry {
  focused: boolean;
  start: number;
  end: number;
  composed: string | null;
}

/**
 * The Note's one input (#3677, #3731, #3900): one rounded box, the only thing that draws its
 * outline. Its rows lay out inside it on the same right edge: the conversation when it opens
 * upward, the top row while the AI has a line, the typing row (the words, and Send, which is Stop
 * while a request runs and nothing is typed: words typed then go into its run, #3765), and under
 * it what the request is about (a chip naming the Note—plus selected text, or "Working in …"
 * locked to the running Note while viewing another) with the model and the mode at its end. It is
 * at the Note's foot, or at the column's foot while the column is open, drawn anew in each place,
 * so it takes the focus and the caret along with the words its owner keeps.
 */
export function NoteAskInput({
  mindId,
  conversationId,
  noteTitle,
  workingMindId = null,
  workingNoteTitle = "",
  onOpenWorkingNote,
  words,
  onWords,
  quote,
  onWholeNote,
  scope = null,
  allScopeFallback,
  onScopeChange,
  walledFolderId = null,
  working,
  canStop = working,
  stopping = false,
  onSend,
  onStop,
  onKeyDown,
  carry,
  otherNote = null,
  line = null,
  queued = null,
  panel = null,
}: {
  mindId: string;
  conversationId: string | null;
  noteTitle: string;
  workingMindId?: string | null;
  workingNoteTitle?: string;
  onOpenWorkingNote?(): void;
  words: string;
  onWords(words: string): void;
  quote: string;
  onWholeNote(): void;
  scope?: SearchScope | null;
  allScopeFallback?: AllScopeFallback;
  onScopeChange?(next: SearchScope | null): void;
  walledFolderId?: string | null;
  working: boolean;
  canStop?: boolean;
  stopping?: boolean;
  onSend(): void;
  onStop(): void;
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void;
  carry: RefObject<InputCarry | null>;
  otherNote?: ReactNode;
  /** The top row's left part: the AI's line, or the handle that opens the conversation. */
  line?: ReactNode;
  queued?: ReactNode;
  /** The conversation, opened upward inside the box. */
  panel?: ReactNode;
}) {
  const t = useT();
  const language = useLanguage();
  const activePairing = useBackgroundAgent(mindId);
  const library = useAppStore((state) => state.library);
  const documents = useAppStore((state) => state.documents);
  const openSettings = useAppStore((state) => state.openSettings);
  const tagKey = scope?.tagIds.join(",") ?? "";
  const [tagDocIds, setTagDocIds] = useState<string[]>([]);
  useEffect(() => {
    const tagIds = tagKey ? tagKey.split(",") : [];
    if (tagIds.length === 0) {
      setTagDocIds((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const liveIds = new Set(documents.map((doc) => doc.id));
    let current = true;
    void Promise.all(tagIds.map((tagId) => core.listDocuments({ tagId })))
      .then((lists) => {
        if (!current) return;
        setTagDocIds([
          ...new Set(
            lists.flatMap((list) => list.map((doc) => doc.id)).filter((id) => liveIds.has(id)),
          ),
        ]);
      })
      .catch(() => {
        if (current) setTagDocIds([]);
      });
    return () => {
      current = false;
    };
  }, [tagKey, documents]);
  const limitId = useId();
  const input = useRef<HTMLTextAreaElement | null>(null);
  const actionButton = useRef<HTMLButtonElement | null>(null);
  const actionFocused = useRef(false);
  const underRef = useRef<HTMLDivElement | null>(null);
  useNoteAskUnderFit(underRef);
  const questionHere = useAppStore((state) => state.questionToStart?.mindId === mindId);
  useEffect(() => {
    if (!questionHere) return;
    input.current?.focus();
    useAppStore.getState().questionStarted();
  }, [questionHere]);
  const composing = useRef<{ words: string; at: number } | null>(null);
  const caretAfter = useRef<{ at: number; words: string } | null>(null);
  const wordsTo = useRef(onWords);
  wordsTo.current = onWords;
  useLayoutEffect(() => {
    const element = input.current;
    const was = carry.current;
    carry.current = null;
    if (element && was?.focused) {
      element.focus();
      element.setSelectionRange(was.start, was.end);
      if (was.composed !== null) caretAfter.current = { at: was.start, words: was.composed };
    }
    return () => {
      if (!element) return;
      // A composition the IME hasn't ended can't move with the box: its letters would stay as
      // typed and the IME's end would add its characters after them. The words go back to what
      // they were before it, and the IME's end writes into the input in its new place.
      const open = composing.current;
      carry.current = {
        focused: document.activeElement === element,
        start: open ? open.at : element.selectionStart,
        end: open ? open.at : element.selectionEnd,
        composed: open?.words ?? null,
      };
      if (open) wordsTo.current(open.words);
    };
  }, [carry]);
  // Once the words are back to what they were, the caret goes to where the composition began.
  useLayoutEffect(() => {
    const after = caretAfter.current;
    if (after === null || after.words !== words || !input.current) return;
    caretAfter.current = null;
    input.current.setSelectionRange(after.at, after.at);
  }, [words]);
  const placeholder = t("noteAsk.placeholder");
  const trimmedLength = words.trim().length;
  const wordsTooLong = trimmedLength > MAX_NOTE_ASK_CHARS;
  const selectionTooLong = quote.length > MAX_NOTE_ASK_CHARS;
  const tooLong = wordsTooLong || selectionTooLong;
  const actionDisabled = canStop && trimmedLength === 0 ? stopping : trimmedLength === 0 || tooLong;
  useLayoutEffect(() => {
    if (!actionDisabled || !actionFocused.current) return;
    const active = document.activeElement;
    if (
      active === actionButton.current ||
      active === document.body ||
      active === document.documentElement
    ) {
      actionFocused.current = false;
      input.current?.focus();
    }
  }, [actionDisabled]);
  const actionFocusProps = {
    ref: actionButton,
    onFocus: () => {
      actionFocused.current = true;
    },
    onBlur: (event: { currentTarget: HTMLButtonElement }) => {
      if (!event.currentTarget.disabled) actionFocused.current = false;
    },
  };
  const workingElsewhere =
    working && workingMindId !== null && workingMindId !== "" && workingMindId !== mindId;
  return (
    <div
      data-testid="note-ask-box"
      data-mind-id={mindId}
      data-too-long={tooLong ? "" : undefined}
      className="note-ask-box"
    >
      {panel}
      {otherNote}
      {line && (
        <div data-testid="note-ask-top" className="note-ask-top">
          {line}
        </div>
      )}
      {queued}
      <div data-testid="note-ask-row" className="note-ask-row">
        <TypingTextarea
          ref={input}
          data-testid="note-ask-input"
          data-note-ask-input={mindId}
          aria-label={placeholder}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? limitId : undefined}
          placeholder={placeholder}
          rows={1}
          value={words}
          onChange={(event) => onWords(event.target.value)}
          onInput={(event) => {
            const native = event.nativeEvent;
            const inputType = "inputType" in native ? native.inputType : "";
            if (inputType === "historyUndo" && event.currentTarget.value === "") {
              markFieldUndoPending(event.currentTarget);
            } else {
              clearFieldUndoPending(event.currentTarget);
            }
          }}
          onBlur={(event) => clearFieldUndoPending(event.currentTarget)}
          onCompositionStart={(event) => {
            const element = event.currentTarget;
            element.setAttribute("data-composing", "");
            composing.current = { words: element.value, at: element.selectionStart };
          }}
          onCompositionEnd={(event) => {
            event.currentTarget.removeAttribute("data-composing");
            composing.current = null;
          }}
          onKeyDown={onKeyDown}
          className="note-ask-input-text"
        />
        {canStop && trimmedLength === 0 ? (
          <button
            {...actionFocusProps}
            type="button"
            data-testid="note-ask-stop"
            data-stopping={stopping ? "" : undefined}
            aria-busy={stopping || undefined}
            aria-label={t(stopping ? "noteAsk.stopping" : "noteAsk.stop")}
            title={t(stopping ? "noteAsk.stopping" : "noteAsk.stop")}
            disabled={stopping}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onStop}
            className="note-ask-round"
          >
            <StopLineIcon />
          </button>
        ) : (
          <button
            {...actionFocusProps}
            type="button"
            data-testid="note-ask-send"
            aria-label={t("noteAsk.send")}
            title={t("noteAsk.send")}
            disabled={trimmedLength === 0 || tooLong}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onSend}
            className="note-ask-round"
          >
            <AskArrowIcon />
          </button>
        )}
      </div>
      {tooLong && (
        <p id={limitId} role="alert" data-testid="note-ask-too-long" className="note-ask-limit">
          <ProblemMark />
          {wordsTooLong
            ? t("noteAsk.tooLong", {
                count: new Intl.NumberFormat(language).format(trimmedLength),
                max: new Intl.NumberFormat(language).format(MAX_NOTE_ASK_CHARS),
              })
            : t("error.agent.selectionTooLong")}
        </p>
      )}
      <div ref={underRef} data-testid="note-ask-under" className="note-ask-under">
        <div
          className={`note-ask-input-about ${workingElsewhere ? "note-ask-input-about--working" : quote !== "" ? "note-ask-input-about--quote" : ""}`}
        >
          {workingElsewhere ? (
            <button
              type="button"
              data-testid="note-ask-working-note"
              title={t("noteAsk.workingIn.open", { title: workingNoteTitle })}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onOpenWorkingNote}
              className="note-ask-input-quote note-ask-input-chip--working"
            >
              <span aria-hidden="true" className="note-ask-dots">
                <span />
                <span />
                <span />
              </span>
              <span className="truncate">
                {t("noteAsk.workingIn", { title: workingNoteTitle })}
              </span>
            </button>
          ) : quote !== "" ? (
            <span data-testid="note-ask-quote" className="note-ask-input-quote">
              <MindLineIcon className="note-ask-chip-icon" aria-hidden="true" />
              <span className="note-ask-chip-name">{noteTitle}</span>
              <span aria-hidden="true" className="note-ask-chip-sep">
                ·
              </span>
              <span className="note-ask-chip-quote">“{quote}”</span>
              <button
                type="button"
                data-testid="note-ask-quote-remove"
                aria-label={t("noteAsk.wholeNote")}
                title={t("noteAsk.wholeNote")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={onWholeNote}
                className="scope-chip-remove"
              >
                <RemoveIcon />
              </button>
            </span>
          ) : (
            <span
              data-testid="note-ask-note-chip"
              title={noteTitle}
              className="note-ask-input-quote note-ask-input-chip"
            >
              <MindLineIcon className="note-ask-chip-icon" aria-hidden="true" />
              <span className="truncate">{noteTitle}</span>
            </span>
          )}
          {!workingElsewhere &&
            ((scope && hasSearchScope(scope)) || allScopeFallback !== undefined) &&
            onScopeChange && (
              <NoteScopeChip
                scope={scope ?? NO_SCOPE}
                onClear={() => onScopeChange(null)}
                walledFolderId={walledFolderId}
                allFallback={allScopeFallback}
              />
            )}
        </div>
        <NoteAgentChoice mindId={mindId} busy={working && !workingElsewhere} />
        <NoteModelChoice mindId={mindId} conversationId={conversationId} busy={working} />
        <NoteModeChoice mindId={mindId} conversationId={conversationId} />
      </div>
      {(() => {
        const outside =
          !workingElsewhere && scope && hasSearchScope(scope) && activePairing
            ? noteScopeOutsideOf(
                scope,
                activePairing,
                library?.groups ?? [],
                documents,
                library?.assignments,
                tagDocIds,
              )
            : null;
        if (!outside || !activePairing) return null;
        const wording = cantReadWordingFor(
          activePairing.name,
          outside.target,
          outside.walled === true,
        );
        return (
          <ProblemLine
            role="status"
            testId="note-ask-scope-outside"
            className="px-3.5 pb-2"
            action={{
              label: t("meetings.notesAgent.settings"),
              testId: "note-ask-scope-settings",
              onClick: () => openSettings("ai"),
            }}
          >
            {t(wording.key, wording.values)}
          </ProblemLine>
        );
      })()}
      {activePairing?.client === "custom-acp" && (
        <p
          data-testid="note-ask-custom-acp-mode-note"
          className="px-3.5 pb-2 text-small text-ink-meta"
        >
          {t("noteAsk.customAcpModeUnknown", { agent: activePairing.name })}
        </p>
      )}
    </div>
  );
}
