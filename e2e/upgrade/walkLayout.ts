import { join } from "node:path";
import type { Language, WalkSkipped } from "../stress/walkEngine";
import { UPGRADE_ROOT } from "./layout";
import type { Manifest } from "./manifest";

export type WalkEnding = "clean" | "kill";

/** Half clean quit, half SIGKILL kill; combines with `languageOf` for all four pairs. */
export const endingOf = (seed: number): WalkEnding => (seed % 2 === 0 ? "clean" : "kill");

/**
 * Parses comma-separated seeds and inclusive ranges (e.g. `"1,2,3"` or `"101-130"`) into a
 * deduplicated list of positive integers.
 */
export function parseWalkSeeds(raw: string | undefined, fallback = "1"): number[] {
  const input = (raw ?? "").trim() || fallback;
  const out: number[] = [];
  const seen = new Set<number>();
  for (const part of input.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) {
        throw new Error(`Invalid seed range: ${trimmed}`);
      }
      for (let seed = start; seed <= end; seed += 1) {
        if (!seen.has(seed)) {
          seen.add(seed);
          out.push(seed);
        }
      }
      continue;
    }
    const seed = Number(trimmed);
    if (!Number.isInteger(seed) || seed < 0) throw new Error(`Invalid seed: ${trimmed}`);
    if (!seen.has(seed)) {
      seen.add(seed);
      out.push(seed);
    }
  }
  if (out.length === 0) throw new Error(`No valid seeds in "${input}".`);
  return out;
}

/**
 * Controls that existed in v0.1.0-alpha.10 and moved or were removed in this build. The old-side
 * walk skips these rather than pressing them, and reports each skipped control.
 */
export const OLD_MOVED_CONTROLS: ReadonlyMap<string, string> = new Map([
  ["note-column-renewed", "Removed after v0.1.0-alpha.10 (replaced by note-column-later-only)"],
  ["own-ask-option-scope", "Moved/removed from the Ask options menu after v0.1.0-alpha.10"],
  ["own-ask-option-warning", "Moved/removed from the Ask options menu after v0.1.0-alpha.10"],
]);

export const WALK_ROOT = join(UPGRADE_ROOT, "walk");
export const WALK_WORK = join(WALK_ROOT, "work");
export const WALK_SNAPSHOTS = join(WALK_ROOT, "snapshots");

export const walkSeedDirs = (seed: number) => {
  const base = join(WALK_WORK, `seed-${seed}`);
  return {
    base,
    data: join(base, "data"),
    sources: join(base, "sources"),
    linked: join(base, "linked"),
    home: join(base, "home"),
    bin: join(base, "bin"),
    script: join(base, "script"),
    out: join(base, "out"),
  };
};

export const walkSnapshotDir = (seed: number) => join(WALK_SNAPSHOTS, `seed-${seed}`);
export const walkSeedRecordPath = (seed: number) => join(WALK_ROOT, `seed-${seed}.json`);
export const walkReportPath = (seed: number) => join(WALK_ROOT, `report-seed-${seed}.json`);

export interface WalkSeedRecord {
  seed: number;
  from: string;
  language: Language;
  ending: WalkEnding;
  steps: number;
  manifest: Manifest;
  counts: Record<string, unknown>;
  skippedOnOld: WalkSkipped[];
  beforeFaults: { key: string; step: number; text: string }[];
  recordingMeetingIds: string[];
  readingDocumentIds: string[];
  workingConversationIds: string[];
  walked: string[];
}
