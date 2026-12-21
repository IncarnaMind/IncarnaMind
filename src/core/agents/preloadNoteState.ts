import type * as Y from "yjs";
import type { Effect, NoteSelectionBlock } from "../api";
import type { PipeTableSpan } from "./namedNotePlaces";
import type { PreloadedNotePrompt } from "./preloadedRequest";
import { type PreloadNoteFocus, windowNamedNote } from "./preloadNoteWindow";
import type { NamedNote, Settled } from "./proposals";
import { AgentRefusedError } from "./refusals";

export {
  type NoteWindow,
  type PreloadNoteFocus,
  windowNamedNote,
} from "./preloadNoteWindow";

export interface PreloadedNoteDelivery {
  readonly mindId: string;
  readonly prompt: PreloadedNotePrompt;
  readonly cited: readonly string[];
  readonly newlyRecorded: boolean;
}

export interface PreloadNoteActivity {
  pairingId: string;
  tool: "read_mind";
  summary: string;
  outcome: "done";
  problem: null;
  count: number;
  documentIds: string[];
  effects: Effect[];
  durationMs: 0;
}

export interface RenderedNamedNote {
  readonly mindId: string;
  readonly title: string;
  readonly note: NamedNote;
  readonly settled: Settled;
  readonly cited: readonly string[];
  readonly kept?: string;
}

interface PreparedPreloadedNote {
  readonly mindId: string;
  readonly title: string;
  readonly note: NamedNote;
  readonly settled: Settled;
  readonly cited: readonly string[];
  readonly readNumbers: readonly number[] | null;
  readonly hasKept: boolean;
  readonly prompt: PreloadedNotePrompt;
  delivered: boolean;
}

export function createPreloadNoteState(deps: {
  pairingId: string;
  clipSummary: (title: string) => string;
  canReadMind: () => boolean;
  pipeTableAt: (markdown: string, pos: number) => PipeTableSpan | null;
  renderNamed: (mindId: string) => RenderedNamedNote;
  /** Returns whether the last rendered Note is still live and unchanged; throws if reach was lost. */
  isFresh?: (mindId: string) => boolean;
  recordTold: (
    mindId: string,
    note: NamedNote,
    settled: Settled,
    readNumbers: readonly number[] | null,
  ) => (() => void) | undefined;
  consumeKept?: (mindId: string) => (() => void) | null;
  recordDisclosure: (documentIds: readonly string[]) => void;
  recordActivity: (entry: PreloadNoteActivity) => void;
  reportError: (error: unknown) => void;
}) {
  let prepared: PreparedPreloadedNote | null = null;
  let lastFocus: PreloadNoteFocus | undefined;
  const pendingRollbacks: { turnId?: string; rollback: () => void }[] = [];

  const build = (mindId: string, focus?: PreloadNoteFocus): PreparedPreloadedNote | null => {
    if (!mindId || !deps.canReadMind()) return null;
    let rendered: RenderedNamedNote;
    try {
      rendered = deps.renderNamed(mindId);
    } catch {
      return null;
    }
    const windowed = windowNamedNote(rendered.note, deps.pipeTableAt, focus);
    if (!windowed) return null;
    const version = rendered.note.version;
    const payload = {
      mindId,
      version,
      markdown: windowed.markdown,
      ...(windowed.kind === "window" && {
        range: `${windowed.from}–${windowed.to} of ${windowed.total}`,
      }),
      ...(rendered.kept !== undefined && { kept: rendered.kept }),
    };
    const json = JSON.stringify(payload);
    const prompt: PreloadedNotePrompt =
      windowed.kind === "whole"
        ? { kind: "whole", version, json }
        : {
            kind: "window",
            version,
            from: windowed.from,
            to: windowed.to,
            total: windowed.total,
            around: windowed.around,
            json,
          };
    return {
      mindId,
      title: rendered.title,
      note: rendered.note,
      settled: rendered.settled,
      cited: rendered.cited,
      readNumbers: windowed.readNumbers,
      hasKept: rendered.kept !== undefined,
      prompt,
      delivered: false,
    };
  };

  return {
    prepare(mindId: string, focus?: PreloadNoteFocus): PreloadedNotePrompt | null {
      lastFocus = focus;
      prepared = build(mindId, focus);
      return prepared?.prompt ?? null;
    },
    deliver(record?: boolean, turnId?: string): PreloadedNoteDelivery | null {
      const current = prepared;
      if (!current) return null;
      let live: PreparedPreloadedNote;
      try {
        if (deps.canReadMind() && deps.isFresh?.(current.mindId) === true) {
          live = current;
        } else {
          const refreshed = build(current.mindId, lastFocus);
          if (!refreshed) return null;
          live =
            refreshed.note.version === current.note.version &&
            refreshed.settled.version === current.settled.version &&
            refreshed.prompt.kind === current.prompt.kind &&
            refreshed.prompt.json === current.prompt.json &&
            refreshed.hasKept === current.hasKept &&
            refreshed.cited.length === current.cited.length &&
            refreshed.cited.every((id, i) => id === current.cited[i])
              ? current
              : refreshed;
          if (live !== current) prepared = live;
        }
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) deps.reportError(error);
        return null;
      }
      if (record !== true || live.delivered) {
        return {
          mindId: live.mindId,
          prompt: live.prompt,
          cited: live.cited,
          newlyRecorded: false,
        };
      }
      const undoTold = deps.recordTold(live.mindId, live.note, live.settled, live.readNumbers);
      const undoKept = live.hasKept ? (deps.consumeKept?.(live.mindId) ?? null) : null;
      if (undoTold || undoKept) {
        pendingRollbacks.push({
          ...(turnId !== undefined && { turnId }),
          rollback: () => {
            undoKept?.();
            undoTold?.();
          },
        });
      }
      live.delivered = true;
      if (live.cited.length > 0) deps.recordDisclosure(live.cited);
      try {
        deps.recordActivity({
          pairingId: deps.pairingId,
          tool: "read_mind",
          summary: deps.clipSummary(live.title),
          outcome: "done",
          problem: null,
          count: 1,
          documentIds: [...live.cited],
          effects: [{ action: "read", scope: { kind: "mind", mindId: live.mindId } }],
          durationMs: 0,
        });
      } catch (error) {
        deps.reportError(error);
      }
      return {
        mindId: live.mindId,
        prompt: live.prompt,
        cited: live.cited,
        newlyRecorded: true,
      };
    },
    settle(succeeded: boolean, turnId?: string): void {
      if (pendingRollbacks.length === 0) return;
      const matched: (() => void)[] = [];
      for (let i = pendingRollbacks.length - 1; i >= 0; i -= 1) {
        const entry = pendingRollbacks[i];
        if (!entry) continue;
        if (turnId !== undefined && entry.turnId !== turnId) continue;
        pendingRollbacks.splice(i, 1);
        matched.push(entry.rollback);
      }
      if (!succeeded) {
        for (const rollback of matched) rollback();
      }
    },
  };
}

/** Prepares preloaded Note text for a conversation turn unless empty or a whole-Note check (#4852). */
export function prepareNoteForTurn(input: {
  empty: boolean;
  wholeNoteCheck: boolean;
  hasCheckTask: boolean;
  isCheckPurpose: boolean;
  selection: readonly NoteSelectionBlock[] | null;
  quote: string;
  caret: string;
  prepare?: (focus?: PreloadNoteFocus) => PreloadedNotePrompt | null;
}): PreloadedNotePrompt | undefined {
  if (input.empty || input.wholeNoteCheck || input.hasCheckTask || input.isCheckPurpose) {
    return undefined;
  }
  return (
    input.prepare?.({
      selection: input.selection,
      quote: input.quote,
      caret: input.caret,
    }) ?? undefined
  );
}

/** Delivers prepared Note text at prompt delivery (#4852). */
export function deliverNoteForTurn(
  prepared: PreloadedNotePrompt | undefined,
  deliver: ((record?: boolean, turnId?: string) => PreloadedNoteDelivery | null) | undefined,
  record: boolean | undefined,
  turnId?: string,
): PreloadedNotePrompt | undefined {
  if (!prepared) return undefined;
  return deliver?.(record, turnId)?.prompt;
}

/** Tracks whether a rendered Y.Doc and its surrounding scope metadata stayed untouched (#4852). */
export function createNoteFreshnessWatch() {
  let watch: {
    mindId: string;
    doc: Y.Doc;
    meta: string;
    dirty: boolean;
    dispose: () => void;
  } | null = null;
  const metaKey = (
    mindId: string,
    title: string,
    own: boolean,
    kept: string | undefined,
    inScope: Iterable<string>,
    live: readonly { readonly id: string }[],
  ) =>
    `${mindId}\u0000${title}\u0000${own ? 1 : 0}\u0000${kept ?? ""}\u0000${[...inScope].join("\u0000")}\u0001${live.map((d) => d.id).join("\u0000")}`;
  return {
    metaKey,
    track(mindId: string, doc: Y.Doc | null | undefined, meta: string): void {
      watch?.dispose();
      watch = null;
      if (!doc) return;
      const state = { mindId, doc, meta, dirty: false, dispose: () => {} };
      const onUpdate = () => {
        state.dirty = true;
        doc.off("update", onUpdate);
      };
      doc.on("update", onUpdate);
      state.dispose = () => doc.off("update", onUpdate);
      watch = state;
    },
    isFresh(
      mindId: string,
      meta: () => string,
      currentDoc: () => Y.Doc | null | undefined,
    ): boolean {
      if (!watch || watch.mindId !== mindId || watch.dirty) return false;
      if (meta() !== watch.meta) return false;
      return currentDoc() === watch.doc && !watch.dirty;
    },
  };
}
