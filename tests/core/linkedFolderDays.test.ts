import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { watchFoldersForReal } from "../helpers/core";
import { walkLinkedFolderDay } from "../helpers/linkedFolderDayWalk";

/*
 * Random days in a Linked folder: exercises real OS folder watching across plain, atomic,
 * delete-create and rapid saves, renames (including case-only), subfolder moves, copies, swaps,
 * deletes, kind replacements, unreadable/empty moments, whole-folder moves, unlink/relink,
 * two Linked folders, closed-app edits, and interleaved highlights, comments, Citations,
 * file/Note checks, Don't cite, Folder moves, and delete/restore.
 * LINKED_FOLDERS="<first>:<count>" runs other seeds.
 */

watchFoldersForReal();

const [FIRST = 1, COUNT = 5] = (process.env.LINKED_FOLDERS ?? "1:5").split(":").map(Number);
if (!(Number.isInteger(FIRST) && Number.isInteger(COUNT) && FIRST > 0 && COUNT > 0))
  throw new Error('LINKED_FOLDERS is "<first seed>:<count>" with whole positive numbers');
const seeds = Array.from({ length: COUNT }, (_, at) => FIRST + at);
const TIMEOUT = 60_000 + COUNT * 25_000;

describe("Linked folder random days", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=files in a Linked folder stay untouched on disk, each readable file appears once in the Library, highlights/comments/Citations/checks stay with their file and flag changed words, watcher and closed-app reconciliation reach the same state, and unchanged files are not re-read; fails_when=any invariant breaks on any seeded day
  test("random days in a Linked folder", { timeout: TIMEOUT }, async () => {
    const bad: string[] = [];
    for (const seed of seeds) {
      const { steps, faults, extractingEvents, realContentReads } = await walkLinkedFolderDay(seed);
      if (faults.length > 0) {
        bad.push(
          `seed ${seed} (reads ${extractingEvents}/${realContentReads}): ${steps.join(" > ")}\n  ${faults.join("\n  ")}`,
        );
      }
    }
    expect(bad).toEqual([]);
  });
});
