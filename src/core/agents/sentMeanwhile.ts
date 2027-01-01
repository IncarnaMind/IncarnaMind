import type { Logger, OwnAiPrompt } from "../adapters";
import type { ClosestPlacesResult } from "./closestPlaces";
import type { ClosestPlacesTurnHandle } from "./closestPlacesTurn";
import type { NoteRequestPurpose } from "./noteAskPurpose";
import type { PreloadedNotePrompt } from "./preloadedRequest";
import { fittingRequest, type RequestPreloads } from "./requestPreloads";

export interface SentRequest {
  turnId: string;
  purpose?: NoteRequestPurpose;
  /** The Note's check data drawn for a Check sent meanwhile: null when there was none to draw. */
  checkTask?: string | null;
  /** A fix request's structure, its words written only as it goes (#4059). */
  fix?: unknown;
  /** An app-composed request whose quotes re-check at delivery (#822). */
  composed?: { kind: string };
  /** Quote-gating record kept after editing a held Fix or reading a damaged/legacy row (#822). */
  quoteCheck?: unknown;
  /** Non-blocking closest-places search started beside file layout (#4854). */
  closestTurn?: ClosestPlacesTurnHandle;
}

type DeliverCheck = (drawn: string, record?: boolean) => string | null;

/** A Check's check data as its request goes, through the run's own delivery when it has one. */
export const checkTaskAtDelivery = (
  task: string | null | undefined,
  deliver: DeliverCheck | undefined,
  record: boolean | undefined,
): string | undefined =>
  task ? ((deliver ? deliver(task, record) : task) ?? undefined) : undefined;

/**
 * A request sent meanwhile as the run sends it: built as it goes when its words or check data can
 * change by then, with its Check's check data only while the request still fits what `client`
 * takes whole; else without it, the AI reading the Note through its Tools as a first request's
 * does, and the draw left undelivered (#4341). `prepare` runs once, as the request goes.
 */
type SentPrepared =
  | ((checkTask: string | undefined) => string)
  | {
      note: PreloadedNotePrompt | undefined;
      places?: ClosestPlacesTurnHandle;
      build: (
        checkTask: string | undefined,
        note: PreloadedNotePrompt | undefined,
        places: ClosestPlacesResult | null,
      ) => string;
    };

function sentPrompt<E extends SentRequest>(
  client: string,
  entry: E,
  deliver: () => DeliverCheck | undefined,
  deliverNote: () =>
    | ((record?: boolean, turnId?: string) => PreloadedNotePrompt | null)
    | undefined,
  prepare: (entry: E) => SentPrepared,
): OwnAiPrompt {
  const build = () => {
    const raw = prepare(entry);
    const ready =
      typeof raw === "function"
        ? {
            note: undefined,
            places: undefined,
            build: (checkTask: string | undefined) => raw(checkTask),
          }
        : raw;
    const placesReady = Boolean(ready.places?.peekIfReady());
    const prepared = {
      note: Boolean(ready.note),
      transcript: false,
      offer: Boolean(entry.checkTask),
      places: placesReady,
    };
    const request = (preloads: RequestPreloads, record?: boolean) => {
      const note =
        preloads.note && ready.note
          ? (deliverNote()?.(record, entry.turnId) ?? undefined)
          : undefined;
      const places = preloads.places
        ? ((record === true ? ready.places?.takeIfReady() : ready.places?.peekIfReady()) ?? null)
        : null;
      return {
        prompt: ready.build(
          preloads.offer ? checkTaskAtDelivery(entry.checkTask, deliver(), record) : undefined,
          note,
          places,
        ),
        placesUsed: Boolean(preloads.places),
      };
    };
    // Sent into the running session: no instructions are wrapped into it.
    const sent = fittingRequest(client, "", prepared, request, true, undefined);
    if (ready.places) {
      if (!placesReady) ready.places.takeIfReady();
      else if (!sent.placesUsed) ready.places.cancel();
    }
    return sent.prompt;
  };
  return entry.fix ||
    entry.composed?.kind === "update-citation" ||
    entry.quoteCheck ||
    entry.checkTask ||
    entry.closestTurn ||
    deliverNote() !== undefined
    ? build
    : build();
}

/**
 * How a run hands its AI the requests sent while it goes (#3765), oldest first. A Check sent
 * meanwhile carries the Note's check data as one asked on its own does, drawn before it is handed,
 * and the requests after it wait for it. A request of another Note is never handed: the run's grant
 * is its own Note's, so that one and those after it go once the run ends, in a request of their own
 * (#4343). One its AI has not taken can be taken back.
 */
export function createSentHanding<E extends SentRequest>(deps: {
  sent: E[];
  /** The run's program, whose limit a request sent meanwhile stays under. */
  client: string;
  /** What is done once as a request goes, and what then builds it with the check/note data. */
  prepare(entry: E): SentPrepared;
  deliverCheck(): DeliverCheck | undefined;
  deliverNote?(): ((record?: boolean, turnId?: string) => PreloadedNotePrompt | null) | undefined;
  /** Rolls back any preloaded Note recorded for a queued turn taken back before being taken. */
  cancelNote?(turnId: string): void;
  /** Whether this run's program and Note take check data with a Check. */
  drawsChecks(): boolean;
  drawCheck(again: boolean): Promise<string | null>;
  /** Whether it is of the run's own Note. */
  goesHere(entry: E): boolean;
  /** Optional sync gate run before handing a steered entry to `write`; returning false drops it. */
  canSend?(entry: E): boolean;
  /** Optional async step run right before a steered request is delivered; returning false defers it. */
  beforeSend?(entry: E): Promise<boolean>;
  /** Called when `beforeSend` throws so the request goes ahead with an unavailable notice (#4392). */
  onBeforeSendFailed?(entry: E): void;
  log: Logger;
}) {
  let write: ((id: string, prompt: OwnAiPrompt) => void) | null = null;
  let withdraw: ((id: string) => boolean) | null = null;
  const handed = new Set<E>();
  const drawing = new Set<E>();
  const preparing = new Set<E>();
  const prepared = new Set<E>();

  const runBeforeSend = async (entry: E) => {
    let ok = true;
    try {
      if ((await deps.beforeSend?.(entry)) === false) ok = false;
    } catch (error) {
      deps.log.warn("agents.ownAiConversation.sentPrepareFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      deps.onBeforeSendFailed?.(entry);
    }
    preparing.delete(entry);
    if (ok) {
      prepared.add(entry);
      flush();
    }
  };

  const draw = async (entry: E, again: boolean) => {
    try {
      entry.checkTask = await deps.drawCheck(again);
    } catch (error) {
      deps.log.warn("agents.ownAiConversation.sentCheckNotDrawn", {
        error: error instanceof Error ? error.name : "unknown",
      });
      entry.checkTask = null;
    }
    drawing.delete(entry);
    flush();
  };

  function flush(): void {
    if (!write) return;
    for (const entry of [...deps.sent]) {
      if (handed.has(entry)) continue;
      if (!deps.goesHere(entry)) return;
      const { purpose } = entry;
      if (purpose?.kind === "check" && entry.checkTask === undefined && deps.drawsChecks()) {
        if (!drawing.has(entry)) {
          drawing.add(entry);
          void draw(entry, purpose.again === true);
        }
        return;
      }
      if (deps.beforeSend && !prepared.has(entry)) {
        if (!preparing.has(entry)) {
          preparing.add(entry);
          void runBeforeSend(entry);
        }
        return;
      }
      if (deps.canSend && !deps.canSend(entry)) {
        const at = deps.sent.indexOf(entry);
        if (at !== -1) deps.sent.splice(at, 1);
        continue;
      }
      handed.add(entry);
      write(
        entry.turnId,
        sentPrompt(
          deps.client,
          entry,
          deps.deliverCheck,
          deps.deliverNote ?? (() => undefined),
          deps.prepare,
        ),
      );
    }
  }

  return {
    /** Hands on what waits, the request just sent too, once the run can send it. */
    flush,
    /** The run's AI can be sent requests from now: a run begun anew is handed each again. */
    begin(send: (id: string, prompt: OwnAiPrompt) => void, takeBack?: (id: string) => boolean) {
      write = send;
      withdraw = takeBack ?? null;
      handed.clear();
      flush();
    },
    end(): void {
      write = null;
      withdraw = null;
      handed.clear();
    },
    /**
     * Takes back a request sent meanwhile that its AI has not taken, once `record` has written it
     * gone: null when there is none to take; else what `record` answered. When `record` throws, the
     * request stays and is handed again, where a second try finds it (#4343).
     */
    takeBack(turnId: string, told: () => void, record: () => boolean): boolean | null {
      const entry = deps.sent.find((each) => each.turnId === turnId);
      if (!entry || (handed.has(entry) && !withdraw?.(turnId))) return null;
      handed.delete(entry);
      let recorded: boolean;
      try {
        recorded = record();
      } catch (error) {
        flush();
        throw error;
      }
      deps.sent.splice(deps.sent.indexOf(entry), 1);
      entry.closestTurn?.cancel();
      deps.cancelNote?.(turnId);
      told();
      return recorded;
    },
    /** Drops every queued request matching `match`, withdrawing any already handed to the AI. */
    drop(match: (entry: E) => boolean): E[] {
      const removed: E[] = [];
      for (let i = deps.sent.length - 1; i >= 0; i -= 1) {
        const entry = deps.sent[i];
        if (!entry || !match(entry)) continue;
        if (handed.has(entry)) {
          withdraw?.(entry.turnId);
          handed.delete(entry);
        }
        deps.sent.splice(i, 1);
        entry.closestTurn?.cancel();
        deps.cancelNote?.(entry.turnId);
        removed.push(entry);
      }
      return removed;
    },
  };
}
