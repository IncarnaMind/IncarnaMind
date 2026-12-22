import { expect, test } from "vitest";
import type { Document, DocumentKind } from "../../src/core/api";
import { addedDraft, addedToPick } from "../../src/renderer/src/addedDraft";

const file = (kind: DocumentKind, n: number) => ({ id: `${kind}-${n}`, kind }) as Document;

// protects=#4972: an add offers Check for its one Word file, without one for its one deck, and for a workbook only when it is the one Office file; two of the kind that would win offer none, and files added earlier don't count; fails_when=a source is offered as the draft, one of two drafts is guessed, or a lone deck or workbook gets no Check
test.each<{ added: DocumentKind[]; draft: string | undefined }>([
  { added: ["docx", "pptx", "xlsx", "pdf"], draft: "docx-0" },
  { added: ["docx", "docx", "pptx"], draft: undefined },
  { added: ["pptx", "xlsx", "xlsx", "pdf"], draft: "pptx-0" },
  { added: ["pptx", "pptx", "xlsx"], draft: undefined },
  { added: ["markdown", "csv", "xlsx"], draft: "xlsx-2" },
  { added: ["pdf", "markdown", "xlsx"], draft: undefined },
  { added: ["xlsx", "xlsx", "pdf"], draft: undefined },
  { added: ["pdf", "text", "csv"], draft: undefined },
])("the draft among $added is $draft", ({ added, draft }) => {
  const files = added.map(file);
  const earlier = file("docx", 99);
  expect(addedDraft([earlier, ...files], new Set(files.map(({ id }) => id)))?.id).toBe(draft);
});

// protects=#4992: PDFs beside one workbook, with no Word file or deck among them, let the User pick which of the files just added to check; fails_when=the workbook is guessed again, a picture is listed, or any other add asks for a pick
test.each<{ added: DocumentKind[]; listed: string[] }>([
  { added: ["pdf", "xlsx"], listed: ["pdf-0", "xlsx-1"] },
  {
    added: ["pdf", "pdf", "xlsx", "csv", "image"],
    listed: ["pdf-0", "pdf-1", "xlsx-2", "csv-3"],
  },
  { added: ["pdf", "xlsx", "docx"], listed: [] },
  { added: ["pdf", "xlsx", "pptx", "pptx"], listed: [] },
  { added: ["pdf", "xlsx", "xlsx"], listed: [] },
  { added: ["pdf", "pdf"], listed: [] },
  { added: ["xlsx", "csv"], listed: [] },
])("the files to pick from among $added are $listed", ({ added, listed }) => {
  const files = added.map(file);
  const ids = new Set(files.map(({ id }) => id));
  expect(addedToPick([file("pdf", 99), ...files], ids).map(({ id }) => id)).toEqual(listed);
});

// protects=#4956: files added after a check that had nothing to check against are offered for that file's check, not for one of their own; fails_when=the workbook added as a source is offered as the draft
test("files added for a file whose check waits for them name that file", () => {
  const waits = file("docx", 0);
  const sources = [file("markdown", 1), file("xlsx", 2)];
  const all = [waits, ...sources];
  const ids = new Set(sources.map(({ id }) => id));
  expect(addedDraft(all, ids, waits.id)).toBe(waits);
  expect(addedDraft(all, ids)).toBe(sources[1]);
  expect(addedDraft(sources, ids, waits.id)).toBe(sources[1]);
  expect(addedDraft(all, new Set(), waits.id)).toBeUndefined();
});
