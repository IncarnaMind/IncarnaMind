import { expect, type Page } from "@playwright/test";
import type { Citation, Document } from "../../src/core/api";
import type { CorpusFile } from "./corpus";
import { viaCore } from "./layout";

export async function documentsSettled(
  window: Page,
  count: number,
  minutes = 20,
): Promise<Document[]> {
  let documents: Document[] = [];
  await expect
    .poll(
      async () => {
        documents = await viaCore(window, (core) => core.listDocuments(), null);
        const settled = documents.filter((document) =>
          ["ready", "failed", "no-text", "unreadable"].includes(document.status),
        );
        return documents.length >= count && settled.length === documents.length;
      },
      { timeout: minutes * 60_000, intervals: [2_000] },
    )
    .toBe(true);
  return documents;
}

/** Citations of the corpus's own lines, each found as a person's search finds it and cited. */
export async function citationsOf(
  window: Page,
  files: readonly CorpusFile[],
  documents: readonly Document[],
  wanted: number,
): Promise<Citation[]> {
  const quotable = files.filter((file) => file.lines.length > 0);
  const perFile = Math.ceil(wanted / quotable.length);
  const asked: { name: string; line: string }[] = [];
  for (const file of quotable) {
    const name =
      file.path
        .split("/")
        .at(-1)
        ?.replace(/\.[^.]+$/, "") ?? "";
    for (const line of file.lines.slice(0, perFile)) asked.push({ name, line });
  }
  const names = new Map(documents.map((document) => [document.id, document.name]));
  const found = await viaCore(
    window,
    async (core, given) => {
      const out = [];
      for (const { line } of given) {
        const results = await core.searchPassages(line);
        const hit = results.find((result) => result.text.includes(line));
        if (!hit) continue;
        const citation = await core.citePassage({ passageId: hit.passageId, text: line });
        if (citation) out.push(citation);
      }
      return out;
    },
    asked,
  );
  expect(found.length, `Citations made of ${asked.length} lines asked`).toBeGreaterThan(
    asked.length * 0.9,
  );
  for (const citation of found) expect(names.has(citation.documentId)).toBe(true);
  return found.slice(0, wanted);
}
