import { useEffect, useRef, useState } from "react";
import type { AllItem } from "../../allItems";
import { core } from "../../core";
import { logCaught } from "../../errorLog";
import { useAppStore } from "../../store";

const SETTLE_MS = 150;
const SAVE_DEBOUNCE_MS = 500;
const MAX_CACHED_PREVIEWS = 300;

interface CacheEntry {
  version: string;
  text: string;
}

const previewCache = new Map<string, CacheEntry>();

export function clearMindPreviewCache(): void {
  previewCache.clear();
}

function storePreview(mindId: string, version: string, text: string) {
  if (previewCache.has(mindId)) previewCache.delete(mindId);
  previewCache.set(mindId, { version, text });
  while (previewCache.size > MAX_CACHED_PREVIEWS) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
}

/**
 * Reads multi-line card preview text on demand only for Notes currently drawn on All's grid,
 * leaving Home's single-line `listMindSnippets` untouched and avoiding reading 8 lines for
 * thousands of Notes at startup.
 */
export function useMindPreviews(
  drawn: readonly AllItem[],
  enabled: boolean,
): ReadonlyMap<string, string> {
  const targets = enabled
    ? drawn.flatMap((each) =>
        each.ref.kind === "mind" ? [{ id: each.ref.id, version: each.changedAt }] : [],
      )
    : [];
  const signature = targets.map((each) => `${each.id}:${each.version}`).join("|");
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const minds = useAppStore((state) => state.minds);
  const [tick, setTick] = useState(0);
  const [saveSeq, setSaveSeq] = useState(0);
  const initialized = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const dirty = new Set<string>();
    const stop = core.on("mind.update", ({ mindId }) => {
      if (!targetsRef.current.some((each) => each.id === mindId)) return;
      dirty.add(mindId);
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const id of dirty) previewCache.delete(id);
        dirty.clear();
        setSaveSeq((count) => count + 1);
      }, SAVE_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [enabled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: signature tracks drawn Note ids/versions and minds retries refused previews on list reload.
  useEffect(() => {
    if (!enabled || targetsRef.current.length === 0) return;
    let current = true;
    const run = () => {
      const wanted = targetsRef.current.filter(
        (each) => previewCache.get(each.id)?.version !== each.version,
      );
      if (wanted.length === 0) return;
      const versionById = new Map(wanted.map((each) => [each.id, each.version]));
      void core
        .readMindPreviews(wanted.map((each) => each.id))
        .then((rows) => {
          const found = new Map(rows.map((each) => [each.mindId, each.text]));
          for (const [id, version] of versionById) {
            storePreview(id, version, found.get(id) ?? "");
          }
          if (current) setTick((count) => count + 1);
        })
        .catch(logCaught);
    };
    if (!initialized.current) {
      initialized.current = true;
      run();
      return () => {
        current = false;
      };
    }
    const timer = setTimeout(run, SETTLE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [enabled, signature, saveSeq, minds]);

  const map = new Map<string, string>();
  if (!enabled) return map;
  // Touch tick so React reads fresh cache values after async load.
  void tick;
  for (const target of targets) {
    const cached = previewCache.get(target.id);
    if (cached && cached.text !== "") map.set(target.id, cached.text);
  }
  return map;
}
