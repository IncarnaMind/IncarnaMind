import { useEffect, useRef, useState } from "react";
import type { CheckItem, CheckItemState } from "../../../../core/api";
import { type AllItem, checkItemOf } from "../../allItems";
import { core } from "../../core";
import { useAppStore } from "../../store";

const READ_AGAIN_MS = 150;

const sameState = (a: CheckItemState | undefined, b: CheckItemState): boolean =>
  a !== undefined &&
  a.kind === b.kind &&
  a.done === b.done &&
  a.total === b.total &&
  a.look === b.look &&
  a.targetId === b.targetId;

const itemSignature = (key: string, check: CheckItem): string => {
  if (check.kind === "file") return `${key}:${check.contentHash ?? ""}`;
  if (check.kind === "canvas") return `${key}:${check.version}`;
  return key;
};

/**
 * Check states for the items currently drawn in All, from `core.checkStates` (#4169, #4170).
 * Queries only the visible slice so a 2,000-Document list stays fast, and refreshes as checks run.
 */
export function useAllCheckStates(drawn: readonly AllItem[]): ReadonlyMap<string, CheckItemState> {
  const [states, setStates] = useState<ReadonlyMap<string, CheckItemState>>(() => new Map());
  const entries = drawn.flatMap((each) => {
    const check = checkItemOf(each);
    return check ? [{ key: each.key, check }] : [];
  });
  const signature = entries.map(({ key, check }) => itemSignature(key, check)).join("|");
  const latest = useRef(entries);
  latest.current = entries;
  const loadedOnce = useRef(false);

  useEffect(() => {
    if (signature === "") return;
    const batch = latest.current;
    const keys = new Set(batch.map((each) => each.key));
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const read = () => {
      core
        .checkStates(batch.map((each) => each.check))
        .then((found) => {
          if (!live) return;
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
          if (live) useAppStore.getState().reportError(error);
        });
    };

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(read, READ_AGAIN_MS);
    };

    if (!loadedOnce.current) {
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
      live = false;
      clearTimeout(timer);
      for (const off of offs) off();
    };
  }, [signature]);

  return states;
}
