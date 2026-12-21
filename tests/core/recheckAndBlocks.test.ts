/**
 * Citation rechecking (`core.recheckCitation` -> `quoteNotAtItsPlace`, `changedParts`, and
 * `quotedWordsOnPage`).
 */
import { writeFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import type { CitationToRecheck } from "../../src/core";
import { quotedWordsOnPage } from "../../src/shared/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

describe("Rechecking citations", { timeout: 60_000 }, () => {
  test("recheckCitation detects moved quotes (quoteNotAtItsPlace), computes changedParts after edits, and quotedWordsOnPage verifies quoted words", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir);
    const v1 = [
      "# Overview",
      "",
      "The harbour handles twelve thousand containers each quarter.",
      "",
      "# Operations",
      "",
      "Crane maintenance runs every Tuesday morning.",
    ].join("\n");
    const filePath = await writeSourceFile(sources, "Harbour.md", v1);
    const [doc] = await addAndProcess(core, [filePath]);
    if (!doc) throw new Error("Missing doc.");

    // quotedWordsOnPage verifies words present and absent at the cited section.
    const cited = {
      documentId: doc.id,
      contentHash: doc.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "section" as const, heading: "Overview" },
      quote: "The harbour handles twelve thousand containers each quarter.",
    };
    const recheck = (input: CitationToRecheck) => core.recheckCitation({ ...input, mindId: null });
    expect(
      await quotedWordsOnPage(recheck, cited, {
        answer: [{ text: "twelve thousand containers each quarter", found: false }],
        closest: null,
      }),
    ).toBe(true);
    expect(
      await quotedWordsOnPage(recheck, cited, {
        answer: [{ text: "ninety thousand containers each quarter", found: false }],
        closest: null,
      }),
    ).toBe(false);

    // Edit the file so the original sentence changes and moves out of Overview into Operations.
    const v2 = [
      "# Overview",
      "",
      "The harbour handles fifteen thousand containers each quarter.",
      "",
      "# Operations",
      "",
      "Crane maintenance runs every Tuesday morning.",
      "",
      "The harbour handles twelve thousand containers each quarter.",
    ].join("\n");
    await writeFile(filePath, v2);
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => expect(docs[0]?.contentHash).not.toBe(doc.contentHash));
    await waitForProcessing(core, [doc.id]);

    // lookElsewhere: true hits quoteNotAtItsPlace() and finds the quote in its new place.
    const moved = await core.recheckCitation({
      ...cited,
      mindId: null,
      contentHash: null,
      lookElsewhere: true,
    });
    expect(moved).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });
    expect("elsewhere" in moved ? moved.elsewhere?.location : null).toEqual({
      kind: "section",
      heading: "Operations",
    });

    // Changing consecutive words in the cited quote computes changedParts (merged consecutive diffs).
    const v3 = [
      "# Overview",
      "",
      "The harbour handles twenty hundred boxes each month.",
      "",
      "# Operations",
      "",
      "Crane maintenance runs every Tuesday morning.",
    ].join("\n");
    await writeFile(filePath, v3);
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => expect(docs[0]?.contentHash).not.toBe(doc.contentHash));
    await waitForProcessing(core, [doc.id]);

    const changed = await core.recheckCitation({
      ...cited,
      mindId: null,
      contentHash: doc.contentHash,
    });
    expect(changed).toMatchObject({ check: "not-found" });
    const parts = "changed" in changed ? changed.changed?.parts : undefined;
    expect(
      parts?.some((p) => p.kind === "removed" && p.text.includes("twelve thousand containers")),
    ).toBe(true);
    expect(parts?.some((p) => p.kind === "added" && p.text.includes("twenty hundred boxes"))).toBe(
      true,
    );
    core.close();
  });
});
