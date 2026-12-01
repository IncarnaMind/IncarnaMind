import { describe, expect, test, vi } from "vitest";
import type { Core, DocumentBatch } from "../../src/core";
import { createBatches } from "../../src/core/library/batches";
import type { Database } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";

/*
 * A window holds the sidebar's rows while a batch of Documents is being added and lets them go
 * when the batch says it has landed (#1329). Every way an add can end has to say that, or the
 * sidebar would stay held with its new Documents hidden: `core.addDocuments` says it in a
 * `finally`, so a failure lands the batch too.
 */

function batchesOf(core: Core): DocumentBatch[] {
  const seen: DocumentBatch[] = [];
  core.on("documents.batch", (batch) => seen.push(batch));
  return seen;
}

const landed = (seen: readonly DocumentBatch[], id?: string) =>
  seen.some((each) => !each.adding && (id === undefined || each.id === id));

describe("a batch of Documents says when it has landed", () => {
  test("an add that fails before it adds anything still says it is done", async () => {
    const core = startCore(await createTempDataFolder());
    const seen = batchesOf(core);
    await expect(core.addDocuments(["not an absolute path"])).rejects.toThrow();
    await vi.waitFor(() => expect(landed(seen)).toBe(true));
    core.close();
  });

  test("an add that adds Documents says it is done when it finishes", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const seen = batchesOf(core);
    const path = await writeSourceFile(sources, "Report.txt", "The harbour handled 20 tonnes.");
    const { batchId, documents } = await core.addDocuments([path]);
    await vi.waitFor(() => expect(landed(seen, batchId)).toBe(true));
    expect(seen.filter((each) => each.id === batchId).at(-1)).toMatchObject({
      adding: false,
      documentIds: documents.map((each) => each.id),
    });
    core.close();
  });

  test("the landing is said at once, not on the progress timer", () => {
    const seen: DocumentBatch[] = [];
    const batches = createBatches({
      db: { all: () => [] } as unknown as Database,
      emit: (batch) => seen.push(batch),
      file: () => undefined,
    });
    const id = batches.begin(null);
    batches.added(id, "a");
    batches.done(id);
    // The timer only says progress, every 250 ms: a window waits for the landing to list the rows.
    expect(seen.map((each) => each.adding)).toEqual([true, false]);
    batches.close();
  });

  // protects=a landed batch reads its Documents at most once a progress interval, so adding thousands at once doesn't slow as each is read (#3989); fails_when=each change of a landed batch's Document reads the whole batch at once
  test("once landed, a batch's changes are said on the progress timer, not each at once (#3989)", () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const batches = createBatches({
        db: {
          all: () => {
            reads++;
            return [
              {
                id: "a",
                status: "queued",
                has_text: 0,
                group_id: null,
                sorting: null,
                waits_in: null,
              },
            ];
          },
        } as unknown as Database,
        emit: () => undefined,
        file: () => undefined,
      });
      const id = batches.begin(null);
      batches.added(id, "a");
      batches.done(id);
      const landed = reads;

      for (let change = 0; change < 100; change++) batches.changed(["a"]);
      expect(reads).toBe(landed);
      vi.advanceTimersByTime(250);
      expect(reads).toBe(landed + 1);
      batches.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
