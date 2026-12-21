import type { Effect, NoteSelectionBlock } from "../api";
import type { PipeTableSpan } from "./namedNotePlaces";
import type { PreloadedNotePrompt } from "./preloadedRequest";
import { type NoteSeenState, type PreloadNoteFocus, windowNamedNote } from "./preloadNoteWindow";
import type { NamedNote, Settled } from "./proposals";
import { AgentRefusedError } from "./refusals";

export {
  type NoteSeenState,
  type NoteSeenUpdate,
  type NoteWindow,
  type PreloadNoteFocus,
  windowNamedNote,
} from "./preloadNoteWindow";

export interface PreloadedNoteDelivery {
  readonly mindId: string;
  readonly prompt: PreloadedNotePrompt;
  readonly cited: readonly string[];
  readonly seen: NoteSeenState | null;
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
  readonly prompt: PreloadedNotePrompt;
  readonly seen: NoteSeenState | null;
  delivered: boolean;
}

export function createPreloadNoteState(deps: {
  pairingId: string;
  clipSummary: (title: string) => string;
  canReadMind: () => boolean;
  pipeTableAt: (markdown: string, pos: number) => PipeTableSpan | null;
  renderNamed: (mindId: string) => RenderedNamedNote;
  recordTold: (
    mindId: string,
    note: NamedNote,
    settled: Settled,
    readNumbers: readonly number[] | null,
  ) => void;
  recordDisclosure: (documentIds: readonly string[]) => void;
  recordActivity: (entry: PreloadNoteActivity) => void;
  reportError: (error: unknown) => void;
}) {
  let prepared: PreparedPreloadedNote | null = null;
  let lastFocus: PreloadNoteFocus | undefined;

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
    const last = focus?.lastSeen;
    if (
      last &&
      last.version === version &&
      (last.whole || (windowed.kind === "window" && last.rangeKey === windowed.rangeKey))
    ) {
      return {
        mindId,
        title: rendered.title,
        note: rendered.note,
        settled: rendered.settled,
        cited: rendered.cited,
        readNumbers: windowed.readNumbers,
        prompt: { kind: "unchanged", version },
        seen: last,
        delivered: false,
      };
    }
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
    const seen: NoteSeenState =
      windowed.kind === "whole"
        ? { version, whole: true }
        : { version, whole: false, rangeKey: windowed.rangeKey };
    return {
      mindId,
      title: rendered.title,
      note: rendered.note,
      settled: rendered.settled,
      cited: rendered.cited,
      readNumbers: windowed.readNumbers,
      prompt,
      seen,
      delivered: false,
    };
  };

  return {
    prepare(mindId: string, focus?: PreloadNoteFocus): PreloadedNotePrompt | null {
      lastFocus = focus;
      prepared = build(mindId, focus);
      return prepared?.prompt ?? null;
    },
    deliver(record?: boolean): PreloadedNoteDelivery | null {
      const current = prepared;
      if (!current) return null;
      let live: PreparedPreloadedNote;
      try {
        const refreshed = build(current.mindId, lastFocus);
        if (!refreshed) return null;
        live =
          refreshed.note.version === current.note.version &&
          refreshed.prompt.kind === current.prompt.kind
            ? current
            : refreshed;
        if (live !== current) prepared = live;
      } catch (error) {
        if (!(error instanceof AgentRefusedError)) deps.reportError(error);
        return null;
      }
      if (record === undefined) {
        return {
          mindId: live.mindId,
          prompt: live.prompt,
          cited: live.cited,
          seen: live.seen,
          newlyRecorded: false,
        };
      }
      deps.recordTold(live.mindId, live.note, live.settled, live.readNumbers);
      if (!record || live.delivered) {
        return {
          mindId: live.mindId,
          prompt: live.prompt,
          cited: live.cited,
          seen: live.seen,
          newlyRecorded: false,
        };
      }
      live.delivered = true;
      if (live.prompt.kind !== "unchanged") {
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
      }
      return {
        mindId: live.mindId,
        prompt: live.prompt,
        cited: live.cited,
        seen: live.seen,
        newlyRecorded: true,
      };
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
  lastSeen: NoteSeenState | null;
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
      lastSeen: input.lastSeen,
    }) ?? undefined
  );
}

/** Delivers prepared Note text at prompt delivery and records what the session saw (#4852). */
export function deliverNoteForTurn(
  prepared: PreloadedNotePrompt | undefined,
  deliver: ((record?: boolean) => PreloadedNoteDelivery | null) | undefined,
  record: boolean | undefined,
  onSeen?: (mindId: string, seen: NoteSeenState) => void,
): PreloadedNotePrompt | undefined {
  if (!prepared) return undefined;
  const delivered = deliver ? deliver(record) : null;
  if (!delivered) return undefined;
  if (record === true && delivered.seen) onSeen?.(delivered.mindId, delivered.seen);
  return delivered.prompt;
}
