import { useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import {
  type FigureSchedule,
  type FigureScheduleRow,
  MIND_CONTENT_FIELD,
  MIND_SIGN_OFFS_FIELD,
} from "../../core/api";
import { applyFigureScheduleChange } from "../../shared/figureSchedule";
import { fingerprintOfMind } from "../../shared/mindState";
import { checkAsked } from "./askedAgent";
import { useChecks } from "./checks";
import { core } from "./core";
import { figurePlace } from "./editor/figurePlaces";
import { mindEditor } from "./editor/openEditors";
import { scrollMindTo } from "./editor/reviewPick";
import { frontTabOfMind, groupsMerged } from "./layoutSlice";
import { startCheckAsking, useMindCheck } from "./mindCheck";
import { useAppStore } from "./store";

export { clearFigureRows, publishFigureRows, useFigureRows } from "./figureRows";

/** The longest a deferred initial schedule fetch waits for the window to be idle. */
const FIRST_SCHEDULE_MS = 1_000;

interface CachedSchedule {
  mindId: string;
  token: string;
  schedule: FigureSchedule;
  documents: readonly unknown[];
  wallKey: string;
  folderId: string | null;
  title: string;
}

const cachedSchedules = new WeakMap<Y.Doc, CachedSchedule>();

export function useFigureSchedule(
  mindId: string,
  doc: Y.Doc | null,
  {
    settleMs = 0,
    deferInitial = false,
  }: {
    /** Milliseconds to coalesce rapid edits before re-fetching; 0 refreshes immediately. */
    settleMs?: number;
    /** Wait for idle before the first fetch so opening a Note paints first (#3943). */
    deferInitial?: boolean;
  } = {},
): FigureSchedule | null {
  const documents = useAppStore((state) => state.documents);
  const mind = useAppStore((state) => state.minds.find((each) => each.id === mindId));
  const wallKey = useAppStore((state) => {
    const groups = (state.library?.groups ?? [])
      .filter((group) => group.keepInside)
      .map((group) => `${group.id}:${group.name}`)
      .sort()
      .join(",");
    const walls = Object.entries(state.library?.documentWalls ?? {})
      .map(([docId, wall]) => `${docId}:${wall.wallId}`)
      .sort()
      .join(",");
    return `${groups}|${walls}`;
  });
  // A Note just deleted leaves the list while its tabs are still closing: it has no schedule to ask for.
  const listed = mind !== undefined;
  const folderId = mind?.folderId ?? null;
  const title = mind?.title ?? "";
  const cached = doc ? cachedSchedules.get(doc) : undefined;
  const matchedCache =
    cached &&
    cached.mindId === mindId &&
    cached.documents === documents &&
    cached.wallKey === wallKey &&
    cached.folderId === folderId &&
    cached.title === title
      ? cached
      : null;
  const [read, setRead] = useState<{ doc: Y.Doc; schedule: FigureSchedule } | null>(() =>
    doc && matchedCache ? { doc, schedule: matchedCache.schedule } : null,
  );
  // The last schedule the core gave, shown or not: the next is asked for as a change to it.
  const given = useRef<{ mindId: string; token: string; schedule: FigureSchedule } | null>(
    matchedCache
      ? { mindId: matchedCache.mindId, token: matchedCache.token, schedule: matchedCache.schedule }
      : null,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Source versions and Folder/title changes invalidate the core projection.
  useEffect(() => {
    if (!doc || !listed) return;
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    let active = true;
    let pending = false;
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first: number | undefined;
    const clearScheduled = () => {
      if (first !== undefined) {
        cancelIdleCallback(first);
        first = undefined;
      }
      clearTimeout(timer);
      timer = undefined;
    };
    // The schedule shown stays until the core's projection of the new text arrives: actions
    // on it are refused once the text moved on (`requireCurrent`).
    const refresh = () => {
      clearScheduled();
      if (pending) {
        changed = true;
        return;
      }
      pending = true;
      changed = false;
      const basis = fingerprintOfMind(doc);
      const held = given.current?.mindId === mindId ? given.current : null;
      core
        .getFigureScheduleChange(mindId, held?.token ?? null)
        .then((change) => {
          const schedule = applyFigureScheduleChange(held, change);
          if (!schedule) {
            // A change to a schedule this window no longer holds: the whole one is asked for.
            given.current = null;
            changed = true;
            return;
          }
          given.current = { mindId, token: change.token, schedule };
          cachedSchedules.set(doc, {
            mindId,
            token: change.token,
            schedule,
            documents,
            wallKey,
            folderId,
            title,
          });
          if (active && schedule.basis === basis && schedule.basis === fingerprintOfMind(doc)) {
            setRead((prev) =>
              prev && prev.doc === doc && prev.schedule === schedule ? prev : { doc, schedule },
            );
          }
        })
        .catch((error: unknown) => {
          if (active) useAppStore.getState().reportError(error);
        })
        .finally(() => {
          pending = false;
          if (active && changed) scheduleRefresh();
        });
    };
    const scheduleRefresh = () => {
      if (settleMs <= 0) {
        refresh();
        return;
      }
      clearScheduled();
      timer = setTimeout(refresh, settleMs);
    };
    blocks.observeDeep(scheduleRefresh);
    // The User's own check marks are kept beside the Blocks; each row says how its mark shows.
    const marks = doc.getMap(MIND_SIGN_OFFS_FIELD);
    marks.observe(refresh);
    const stop = core.on("mind.update", (event) => {
      if (event.mindId === mindId) scheduleRefresh();
    });
    if (deferInitial && typeof requestIdleCallback === "function") {
      first = requestIdleCallback(refresh, { timeout: FIRST_SCHEDULE_MS });
    } else {
      refresh();
    }
    return () => {
      active = false;
      clearScheduled();
      stop();
      blocks.unobserveDeep(scheduleRefresh);
      marks.unobserve(refresh);
    };
  }, [
    mindId,
    doc,
    listed,
    documents,
    mind?.folderId,
    mind?.title,
    wallKey,
    settleMs,
    deferInitial,
  ]);
  return read?.doc === doc ? (read?.schedule ?? null) : null;
}

/** Opens the note's Figure schedule beside it; `focus` false leaves the tab behind the note. */
export async function openFigureSchedule(mindId: string, focus = true): Promise<void> {
  const store = useAppStore.getState();
  let origin = store.layout?.groups.find((group) =>
    group.tabs.some(
      (tab) =>
        tab.id === group.activeTabId && tab.item.kind === "mind" && tab.item.mindId === mindId,
    ),
  );
  if (!origin) {
    await store.openMind(mindId);
    origin = useAppStore
      .getState()
      .layout?.groups.find((group) =>
        group.tabs.some(
          (tab) =>
            tab.id === group.activeTabId && tab.item.kind === "mind" && tab.item.mindId === mindId,
        ),
      );
  }
  if (!origin) return;
  await useAppStore.getState().changeLayout({
    type: "open",
    item: { kind: "figures", mindId },
    where: { in: "side", from: origin.id },
    ...(!focus && { focus }),
  });
}

/**
 * Whether the note's one Check waits for the User's yes (`true`) or runs or ends without one
 * (`false`), as soon as either is known, without waiting for a run to end.
 */
function checkAsks(mindId: string, started: Promise<unknown>): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (asks: boolean) => {
      if (settled) return;
      settled = true;
      stopAsking();
      stopRunning();
      resolve(asks);
    };
    const stopAsking = useMindCheck.subscribe((state) => {
      if (state.asking[mindId]) done(true);
    });
    const stopRunning = useChecks.subscribe((state) => {
      if (state.running[mindId]) done(false);
    });
    void started.then(
      () => done(useMindCheck.getState().asking[mindId] !== undefined),
      () => done(false),
    );
  });
}

/** Whether the Check it starts asks first; a start that rejects is the caller's to report. */
async function startAsking(mindId: string): Promise<boolean> {
  const started = startCheckAsking(mindId);
  let failed = false;
  let failure: unknown;
  const watched = started.catch((error: unknown) => {
    failed = true;
    failure = error;
    return undefined;
  });
  const asks = await checkAsks(mindId, watched);
  if (failed) throw failure;
  return asks;
}

/** Resolves once the note's Check no longer waits for the User's answer. */
function answered(mindId: string): Promise<void> {
  return new Promise((resolve) => {
    if (!useMindCheck.getState().asking[mindId]) return resolve();
    const stop = useMindCheck.subscribe((state) => {
      if (state.asking[mindId]) return;
      stop();
      resolve();
    });
  });
}

/**
 * Tie out figures: runs the one Check when any figure isn't checked since its last edit, then
 * shows the schedule beside the note, which fills in as results come. A Check that asks first
 * (above $1 or under a spending cap) keeps the note's question in front; in a window too narrow
 * for groups side by side the schedule then comes to the front once the User answers. A Check
 * that ends in a line in the note's card instead, such as no AI model set up, keeps the note and
 * its line in front there, the schedule behind: it is why nothing was checked.
 */
export async function tieOutFigures(mindId: string): Promise<void> {
  const schedule = await core.getFigureSchedule(mindId);
  const stale = schedule.rows.some(
    (row) => row.shown.state === "not-checked" || row.shown.state === "needs-recheck",
  );
  const asks = stale ? await startAsking(mindId) : false;
  // A line in the note's card stays in front: a problem, or the User's own AI asked to check (#3587).
  const said = stale && (useChecks.getState().problems[mindId] !== undefined || checkAsked(mindId));
  if (!((asks || said) && groupsMerged())) return openFigureSchedule(mindId);
  await openFigureSchedule(mindId, false);
  if (said) return;
  await answered(mindId);
  // Answered in the note's card, so the note is still in front unless the User has left it.
  if (frontTabOfMind(useAppStore.getState().layout, mindId, groupsMerged()))
    await openFigureSchedule(mindId);
}

/**
 * The figure outlined in its note: the one chosen in the schedule, or the one Show in the note
 * (Space) took the User to, which stays outlined when the schedule's tab gives way to the note
 * and goes at the User's next click or key there.
 */
export const useFigureFocus = create<{
  mindId: string | null;
  row: FigureScheduleRow | null;
  shown: boolean;
}>(() => ({ mindId: null, row: null, shown: false }));
export function focusFigure(
  mindId: string,
  row: FigureScheduleRow | null,
  how: "chosen" | "shown" | "left" = "chosen",
): void {
  const current = useFigureFocus.getState();
  if (row === null && (current.mindId !== mindId || (how === "left" && current.shown))) return;
  useFigureFocus.setState({
    mindId: row ? mindId : null,
    row,
    shown: row !== null && how === "shown",
  });
  const editor = mindEditor(mindId);
  const place = row && editor ? figurePlace(editor.state.doc, row) : null;
  if (editor && place) scrollMindTo(editor, place.from, place.to);
}
