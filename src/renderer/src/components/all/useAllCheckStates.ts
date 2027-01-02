import { useEffect, useRef, useState } from "react";
import type { CheckItem, CheckItemState } from "../../../../core/api";
import { type AllItem, checkItemOf } from "../../allItems";
import { core } from "../../core";
import { useDocumentVersions } from "../../documentVersions";
import { useAppStore } from "../../store";

const READ_AGAIN_MS = 150;

/** Last known Check state per item key, kept across fast scroll and tab/view redraws (#4169). */
const lastKnown = new Map<string, CheckItemState>();

/** Clears the cached Check states (for unit tests). */
export function resetAllCheckStatesCache(): void {
  lastKnown.clear();
}

const sameState = (a: CheckItemState | undefined, b: CheckItemState): boolean =>
  a !== undefined &&
  a.kind === b.kind &&
  a.done === b.done &&
  a.total === b.total &&
  a.look === b.look &&
  a.notFound === b.notFound &&
  a.partly === b.partly &&
  a.outdated === b.outdated &&
  a.targetId === b.targetId;

const itemSignature = (key: string, check: CheckItem): string => {
  if (check.kind === "file") return `${key}:${check.contentHash ?? ""}`;
  if (check.kind === "canvas") return `${key}:${check.version}`;
  return key;
};

/**
 * Check states for the items currently drawn in All, from `core.checkStates` (#4169, #4170).
 * Queries only the visible slice so a 2,000-Document list stays fast, keeps the last known state
 * of every item while it is redrawn so a checked item never looks unchecked on fast scroll, and
 * refreshes as checks run.
 */
export function useAllCheckStates(drawn: readonly AllItem[]): ReadonlyMap<string, CheckItemState> {
  const [states, setStates] = useState<ReadonlyMap<string, CheckItemState>>(
    () => new Map(lastKnown),
  );
  const entries = drawn.flatMap((each) => {
    const check = checkItemOf(each);
    return check ? [{ key: each.key, check }] : [];
  });
  const signature = entries.map(({ key, check }) => itemSignature(key, check)).join("|");
  const versions = useDocumentVersions();
  const latest = useRef(entries);
  latest.current = entries;
  const mounted = useRef(true);
  const lastReadAt = useRef(0);
  const loadedOnce = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again once a Document its results may rest on has another version
  useEffect(() => {
    if (signature === "") return;
    const batch = latest.current;
    const keys = new Set(batch.map((each) => each.key));
    let timer: ReturnType<typeof setTimeout> | undefined;

    const read = () => {
      lastReadAt.current = Date.now();
      core
        .checkStates(batch.map((each) => each.check))
        .then((found) => {
          for (const [index, state] of found.entries()) {
            const entry = batch[index];
            if (!entry || sameState(lastKnown.get(entry.key), state)) continue;
            lastKnown.set(entry.key, state);
          }
          if (!mounted.current) return;
          setStates((previous) => {
            let changed = false;
            const next = new Map(previous);
            for (const [index, state] of found.entries()) {
              const entry = batch[index];
              if (!entry || sameState(previous.get(entry.key), state)) continue;
              next.set(entry.key, state);
              changed = true;
            }
            return changed ? next : previous;
          });
        })
        .catch((error: unknown) => {
          if (mounted.current) useAppStore.getState().reportError(error);
        });
    };

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(read, READ_AGAIN_MS);
    };

    const hasUnknown = batch.some((each) => !lastKnown.has(each.key));
    if (!loadedOnce.current || (hasUnknown && Date.now() - lastReadAt.current >= READ_AGAIN_MS)) {
      loadedOnce.current = true;
      read();
    } else {
      schedule();
    }
    const offs = [
      core.on("checkDoc.changed", (changed) => {
        const key =
          changed.of.kind === "file"
            ? `document:${changed.of.documentId}`
            : `canvas:${changed.of.canvasId}`;
        if (keys.has(key)) schedule();
      }),
      core.on("mind.update", (update) => {
        if (keys.has(`mind:${update.mindId}`)) schedule();
      }),
      core.on("check.running", schedule),
      core.on("agents.ownCheckStarted", schedule),
      core.on("agents.ownCheck", schedule),
      core.on("agents.ownCheckProgress", schedule),
      core.on("agents.askedCheckEnded", schedule),
    ];

    return () => {
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, [signature, versions]);

  return states;
}
