import { type ReactNode, type RefObject, useContext, useEffect, useRef } from "react";
import { useAllView } from "../allView";
import { shortcutLabel } from "../commands/keymap";
import { commands } from "../commands/registry";
import { registerDismissable, useDismissOnEscape } from "../escapeDismiss";
import { useT } from "../i18n";
import { type Said, saidInLine } from "../lineNames";
import { useBreathing, useFade } from "../motion";
import { useAppStore } from "../store";
import { type LineAction, lineShownAt, UNDO_SHOWN_MS, type UndoLineState, useUndo } from "../undo";
import { showsUndoPill } from "../undoPill";
import { useHeld } from "../useHeld";
import { SidebarControlContext } from "./SidebarToggle";

const lineClass = (inPill: boolean) =>
  `${inPill ? "" : "mx-2 pt-0.5 pb-1 pl-2"} flex min-w-0 shrink-0 gap-1 text-small leading-4 text-ink-secondary`;
const changeLineClass = (inPill: boolean) =>
  `${inPill ? "" : "mx-2 pt-0.5 pb-1 pl-2"} min-w-0 shrink-0 text-small leading-4 text-ink-secondary`;
const actionClass =
  "h-6 shrink-0 rounded-md px-1 text-small leading-5 text-ink-secondary hover:bg-hover hover:text-ink";

/**
 * The undo line (CONTEXT.md) at the foot of the sidebar, above Settings: what
 * the User just changed, then Undo, which does what ⌘Z does. One at a time; it
 * goes after a few seconds, with Esc or with the next change, while ⌘Z still
 * reaches the change. An undo the core refuses shows as one problem line with
 * one action, which stays until dismissed: here, or where its change showed
 * its line. Read out politely. With the sidebar out of sight the line is the
 * pill instead (`UndoPill`).
 */
/** Keeps the foot undo line's place in Esc order across sidebar show/hide (UndoLine ↔ UndoPill). */
export function useUndoEscape(): void {
  const id = useUndo((state) => (lineShownAt(state) === null ? (state.line?.id ?? null) : null));
  useEffect(
    () => (id !== null ? registerDismissable(() => useUndo.getState().dismiss()) : undefined),
    [id],
  );
}

export function UndoLine() {
  const line = useUndo((state) => (lineShownAt(state) === null ? state.line : null));
  const sidebar = useContext(SidebarControlContext);
  const foot = useRef<HTMLDivElement>(null);
  const held = useHeld(foot, { focusHolds: true });
  return (
    <div
      ref={foot}
      role="status"
      aria-live="polite"
      data-testid="undo-line"
      className="flex flex-col"
    >
      {!showsUndoPill(sidebar) && line && (
        <UndoLineBody key={line.id} line={line} held={held} dismissOnEscape={sidebar === null} />
      )}
    </div>
  );
}

/**
 * The line of a change made in a place of its own, shown there instead of the sidebar's foot
 * (`Undoable.shownAt`): also a problem in taking it back or doing it again, and the note the undo
 * leaves. Once the place has closed, a problem and a note show at the foot (`lineShownAt`).
 */
export function UndoLineAt({ place, className }: { place: string; className?: string }) {
  const line = useUndo((state) => (lineShownAt(state) === place ? state.line : null));
  useEffect(() => useUndo.getState().showPlace(place), [place]);
  return (
    <div
      aria-live="polite"
      data-testid="undo-line-here"
      data-undo-place={place}
      className={className}
    >
      {line && <UndoLineBody key={line.id} line={line} dismissOnEscape />}
    </div>
  );
}

const report = (error: unknown) => useAppStore.getState().reportError(error);

export function UndoLineBody({
  line,
  inPill = false,
  held = false,
  fade = true,
  dismissOnEscape = false,
}: {
  line: UndoLineState;
  inPill?: boolean;
  held?: boolean;
  fade?: boolean;
  dismissOnEscape?: boolean;
}) {
  const t = useT();
  const shown = useRef<HTMLDivElement>(null);
  const working = useRef<HTMLSpanElement>(null);
  useFade(shown, fade);
  useBreathing(working, Boolean(line.note && line.busy));

  useGoesBy(line.change || line.told || (line.note && !line.busy) ? line.id : null, held);
  useDismissOnEscape(dismissOnEscape, () => useUndo.getState().dismiss());

  if (line.told) {
    const said = saidInLine(t, line.told.says);
    const action = line.told.action;
    if (!action) {
      return (
        <div ref={shown} className={lineClass(inPill)}>
          <span data-testid="undo-message" className="min-w-0 break-words" title={said.fullMessage}>
            {said.message}
          </span>
        </div>
      );
    }
    return (
      <ChangeLine
        said={said}
        undo={<ActionButton action={action} />}
        line={shown}
        inPill={inPill}
      />
    );
  }

  if (line.note) {
    return (
      <div
        ref={shown}
        data-testid="undo-note"
        aria-busy={line.busy || undefined}
        className={`${lineClass(inPill)} items-center`}
      >
        {line.busy && (
          <span
            ref={working}
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-ink-secondary"
          />
        )}
        <span className="min-w-0 break-words">{line.note(t)}</span>
      </div>
    );
  }

  if (line.problem) {
    const { step, reason, fix } = line.problem;
    return (
      <div
        ref={shown}
        role="alert"
        data-testid="undo-problem"
        className={`${lineClass(inPill)} items-end`}
      >
        <span aria-hidden="true" className="mb-[9px] size-1.5 shrink-0 rounded-full bg-attention" />
        <span className="line-clamp-2 min-w-0 mb-1 break-words">
          {t(step === "undo" ? "undo.refused" : "redo.refused", { reason: reason(t) })}
        </span>
        <span aria-hidden="true" className="mb-1">
          ·
        </span>
        <button
          type="button"
          data-testid="undo-fix"
          onClick={() => (fix ? void fix.run().catch(report) : useUndo.getState().dismiss())}
          className={actionClass}
        >
          {fix ? fix.label(t) : t("move.dismiss")}
        </button>
      </div>
    );
  }

  const said = saidInLine(t, line.change.said);
  const { message, fullMessage } = said;
  const { also, addedDocuments } = line.change;
  const undo = (
    <button
      type="button"
      data-testid="undo-action"
      aria-label={t("move.undoLabel", { message: fullMessage ?? message })}
      title={t("undo.title", { shortcut: shortcutLabel("edit.undo") })}
      onClick={() => void useUndo.getState().undo()}
      className={actionClass}
    >
      {t("move.undo")}
    </button>
  );
  if (also || addedDocuments) {
    return (
      <div ref={shown} className={`${lineClass(inPill)} flex-col`}>
        <span data-testid="undo-message" className="min-w-0 break-words text-balance">
          {message}
        </span>
        <span className="-ml-1 flex items-center gap-1">
          {addedDocuments && <AddedFileActions ids={addedDocuments} />}
          {also && (
            <button
              type="button"
              data-testid={also.testId}
              onClick={() => also.run()}
              className={actionClass}
            >
              {also.label(t)}
            </button>
          )}
          <span aria-hidden="true">·</span>
          {undo}
        </span>
      </div>
    );
  }
  return <ChangeLine said={said} undo={undo} line={shown} inPill={inPill} />;
}

/**
 * The message wraps rather than cutting a name within the line's limit, so a narrow pane or a
 * wide system font may take it to a third line (DESIGN.md, Sidebar; #400). Only a name past the
 * limit is cut, in the middle, and the whole message is its tooltip.
 */
function ChangeLine({
  said,
  undo,
  line,
  inPill,
}: {
  said: Said;
  undo: ReactNode;
  line: RefObject<HTMLDivElement | null>;
  inPill: boolean;
}) {
  const whole = said.fullMessage ?? said.message;
  // No-break spaces join the message's last word, the dot and Undo, and they don't break inside
  // their span, so a wrapped line never leaves "· Undo" alone: Chinese can break after any
  // character, and an inline-block may start a line of its own.
  return (
    // Chinese wraps between words, at the quotes around a name, not inside a word (`break-keep`).
    <div ref={line} className={`${changeLineClass(inPill)} break-words break-keep`}>
      <span data-testid="undo-message" title={said.message === whole ? undefined : whole}>
        {said.message}
      </span>
      <span className="whitespace-nowrap">
        <span aria-hidden="true">{"\u00A0·\u00A0"}</span>
        <span className="-my-1 inline-block align-baseline">{undo}</span>
      </span>
    </div>
  );
}

function AddedFileActions({ ids }: { ids: ReadonlySet<string> }) {
  const t = useT();
  const file = useAppStore((state) =>
    ids.size === 1 ? state.documents.find((doc) => ids.has(doc.id)) : undefined,
  );
  const label = file ? t("undo.openAdded", { name: file.name }) : t("undo.showAdded");
  const open = () => {
    const store = useAppStore.getState();
    if (file) {
      void store.openDocument({ documentId: file.id }, { as: "list", focus: true });
    } else {
      store.openLibrary("all");
      useAllView.setState({ batchIds: ids });
    }
  };
  const ask = () => {
    const selection = Array.from(ids, (id) => ({ kind: "document" as const, id }));
    commands
      .run("document.ask", { surface: "library", selection, focus: selection[0] ?? null })
      .catch(report);
  };
  return (
    <>
      <button
        type="button"
        title={label}
        data-testid="open-added-documents"
        className={`${actionClass} min-w-0 shrink! truncate`}
        onClick={open}
      >
        {label}
      </button>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        data-testid="ask-added-documents"
        aria-label={file ? t("documents.ask") : t("library.ask.documents", { count: ids.size })}
        className={actionClass}
        onClick={ask}
      >
        {t("undo.askAdded")}
      </button>
    </>
  );
}

function ActionButton({ action }: { action: LineAction }) {
  const t = useT();
  const label = action.label(t);
  const title = action.shortcut
    ? t("line.actionKeys", { label, keys: shortcutLabel(action.shortcut) })
    : label;
  return (
    <button
      type="button"
      data-testid={action.testId}
      aria-label={title}
      title={title}
      onClick={action.run}
      className={`${actionClass} whitespace-nowrap`}
    >
      {label}
    </button>
  );
}

let expiry: { lineId: number; timer: ReturnType<typeof setTimeout> } | null = null;

/**
 * A change's line goes after a few seconds, unless a newer line took its place; ⌘Z still reaches
 * it. `held`: the pointer or the focus rests on the line, so its clock doesn't run.
 */
export function useGoesBy(lineId: number | null, held = false): void {
  useEffect(() => {
    if (lineId === null || useUndo.getState().line?.id !== lineId) return;
    // The foot and the pill can trade places without giving the same line another ten seconds.
    if (expiry?.lineId === lineId && !held) return;
    if (expiry) {
      clearTimeout(expiry.timer);
      expiry = null;
    }
    if (held) return;
    const timer = setTimeout(() => {
      expiry = null;
      if (useUndo.getState().line?.id === lineId) useUndo.getState().dismiss();
    }, UNDO_SHOWN_MS);
    expiry = { lineId, timer };
  }, [lineId, held]);
}
