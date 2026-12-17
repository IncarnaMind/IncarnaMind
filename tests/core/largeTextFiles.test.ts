import { truncate } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import type { DocumentStatus } from "../../src/core/api";
import { MAX_TEXT_MB } from "../../src/core/documents/readFreshness";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

const MB = 1024 * 1024;

/** A file of `bytes` on disk, text at its start and sparse after it, so the test writes little. */
async function sparseFile(folder: string, name: string, bytes: number): Promise<string> {
  const path = await writeSourceFile(folder, name, "Tide gauges were read hourly.\n");
  await truncate(path, bytes);
  return path;
}

describe("a text file too large to read", { timeout: 60_000 }, () => {
  test("text, Markdown and subtitles over 150 MB, and HTML over 64 MB, fail as too large with their limit", async () => {
    const sources = await createSourceFolder();
    const core = startCore(await createTempDataFolder());
    const over = MAX_TEXT_MB * MB + 1;
    const paths = await Promise.all([
      sparseFile(sources, "Log.txt", over),
      sparseFile(sources, "Notes.md", over),
      sparseFile(sources, "Call.vtt", over),
      sparseFile(sources, "Page.html", 64 * MB + 1),
    ]);

    const documents = await addAndProcess(core, paths);

    expect(documents.map((document) => [document.kind, document.status, document.failure])).toEqual(
      [
        [
          "text",
          "failed",
          { reason: "too-large", message: "Too large to open (limit 150 MB).", limit: 150 },
        ],
        [
          "markdown",
          "failed",
          { reason: "too-large", message: "Too large to open (limit 150 MB).", limit: 150 },
        ],
        [
          "transcript",
          "failed",
          { reason: "too-large", message: "Too large to open (limit 150 MB).", limit: 150 },
        ],
        [
          "html",
          "failed",
          { reason: "too-large", message: "Too large to open (limit 64 MB).", limit: 64 },
        ],
      ],
    );
    core.close();
  });

  test("a Linked folder reads the rest, and the file is read again only once it changes", async () => {
    const sources = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    let core = startCore(dataDir);
    const huge = await sparseFile(sources, "Export.txt", MAX_TEXT_MB * MB + 1);
    const note = await writeSourceFile(
      sources,
      "Plan.md",
      "# Plan\n\nTide gauges are read hourly.",
    );

    await linkAndProcess(core, sources);
    // The large file is hashed before it is added, after the small one.
    const linked = await waitForDocuments(core, (documents) => {
      expect(documentAt(documents, huge).status).toBe("failed");
    });

    expect(documentAt(linked, huge)).toMatchObject({
      status: "failed",
      failure: { reason: "too-large", limit: 150 },
    });
    expect(documentAt(linked, note).status).toBe("ready");

    // Opened again and its folder checked: the same file isn't read again.
    core.close();
    core = startCore(dataDir);
    const hugeId = documentAt(linked, huge).id;
    const seen: DocumentStatus[] = [];
    core.on("document.status", (document) => {
      if (document.id === hugeId) seen.push(document.status);
    });
    const later = await writeSourceFile(sources, "Later.md", "# Later\n\nRead after it.");
    await core.reconcileDocuments();
    await waitForDocuments(core, (documents) => {
      expect(documentAt(documents, later).status).toBe("ready");
    });
    expect(seen.filter((status) => status !== "failed")).toEqual([]);
    expect(documentAt(await core.listDocuments(), huge).status).toBe("failed");

    // Made smaller, it is read.
    await writeSourceFile(sources, "Export.txt", "Tide gauges were read every fifteen minutes.");
    await core.reconcileDocuments();
    await waitForDocuments(core, (documents) => {
      expect(documentAt(documents, huge)).toMatchObject({ status: "ready", failure: null });
    });
    core.close();
  });
});
