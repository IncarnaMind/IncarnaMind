import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { JudgedWith } from "../../core/api";
import { sameJudgedWith } from "../../shared/claimChecks";
import { fingerprintOfMind } from "../../shared/mindState";
import { mindName } from "../../shared/naming";
import { core } from "./core";
import { useAppStore } from "./store";

/** How long the window waits after a change before it asks again: a run of typing asks once. */
const SETTLE_MS = 150;

/** The longest the first question waits for the window to be idle once the Note is shown. */
const FIRST_ASK_MS = 1_000;

const sameLines = (a: ReadonlyMap<string, JudgedWith>, b: ReadonlyMap<string, JudgedWith>) =>
  a.size === b.size && [...a].every(([id, judged]) => sameJudgedWith(judged, b.get(id)));

/**
 * What each result of the Note that keeps what it was judged with would be judged with now, by its
 * id (`JudgedWithNow`), as the core works it out (#3455, #3986): the window reads each result with
 * it, so a sentence whose heading, lead-in, table or slide changed since its check shows Needs
 * re-check here as in exports and the agents' replies. Asked again once a run of changes settles;
 * until the core's answer for the new text comes, the last one stays, as the figure schedule's
 * does, and an answer that reads as the last one keeps it, so the marks aren't read again.
 */
export function useJudgedNow(
  mindId: string,
  doc: Y.Doc | null,
): ReadonlyMap<string, JudgedWith> | null {
  const title = useAppStore((state) => {
    const mind = state.minds.find((each) => each.id === mindId);
    return mind ? mindName(mind) : "";
  });
  const [read, setRead] = useState<{
    doc: Y.Doc;
    lines: ReadonlyMap<string, JudgedWith>;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a rename is when to ask again, as the title frames the Note's sentences once the core counts it (#3986).
  useEffect(() => {
    if (!doc) return;
    let active = true;
    let pending = false;
    let changed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first: number | undefined;
    let last: ReadonlyMap<string, JudgedWith> | null = null;
    const ask = () => {
      timer = undefined;
      first = undefined;
      if (pending) {
        changed = true;
        return;
      }
      pending = true;
      changed = false;
      const basis = fingerprintOfMind(doc);
      core
        .judgedWithNow(mindId)
        .then((now) => {
          if (!active || now.basis !== basis || basis !== fingerprintOfMind(doc)) return;
          const lines = new Map(Object.entries(now.lines));
          if (last && sameLines(last, lines)) return;
          last = lines;
          setRead({ doc, lines });
        })
        .catch((error: unknown) => {
          if (active) useAppStore.getState().reportError(error);
        })
        .finally(() => {
          pending = false;
          if (active && changed) settle();
        });
    };
    const settle = () => {
      if (first !== undefined) cancelIdleCallback(first);
      first = undefined;
      clearTimeout(timer);
      timer = setTimeout(ask, SETTLE_MS);
    };
    // The core sends each change back to every window, this one's own too, once it holds it: the
    // answer asked after it reads it, and a typed key only puts the question off.
    const stop = core.on("mind.update", (event) => {
      if (event.mindId === mindId) settle();
    });
    // The first question waits until the window is idle once the Note is shown, its marks showing
    // as they were stored until the answer comes: asked at once, the question and its answer would
    // stand in the way of the Note's first paint.
    first = requestIdleCallback(ask, { timeout: FIRST_ASK_MS });
    return () => {
      active = false;
      if (first !== undefined) cancelIdleCallback(first);
      clearTimeout(timer);
      stop();
    };
  }, [mindId, doc, title]);
  return read?.doc === doc ? read.lines : null;
}
