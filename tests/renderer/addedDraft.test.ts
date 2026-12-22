import { expect, test } from "vitest";
import type { Document, DocumentKind } from "../../src/core/api";
import { addedDraft } from "../../src/renderer/src/addedDraft";

const file = (kind: DocumentKind, n: number) => ({ id: `${kind}-${n}`, kind }) as Document;

// protects=#4972: an add offers Check for its one Word file, without one for its one deck, and for a workbook only when it is the one Office file; two of the kind that would win offer none, and files added earlier don't count; fails_when=a source is offered as the draft, one of two drafts is guessed, or a lone deck or workbook gets no Check
test.each<{ added: DocumentKind[]; draft: string | undefined }>([
  { added: ["docx", "pptx", "xlsx", "pdf"], draft: "docx-0" },
  { added: ["docx", "docx", "pptx"], draft: undefined },
  { added: ["pptx", "xlsx", "xlsx", "pdf"], draft: "pptx-0" },
  { added: ["pptx", "pptx", "xlsx"], draft: undefined },
  { added: ["pdf", "markdown", "csv", "xlsx"], draft: "xlsx-3" },
  { added: ["xlsx", "xlsx", "pdf"], draft: undefined },
  { added: ["pdf", "text", "csv"], draft: undefined },
])("the draft among $added is $draft", ({ added, draft }) => {
  const files = added.map(file);
  const earlier = file("docx", 99);
  expect(addedDraft([earlier, ...files], new Set(files.map(({ id }) => id)))?.id).toBe(draft);
});

// protects=#4956: files added after a check that had nothing to check against are offered for that file's check, not for one of their own; fails_when=the workbook added as a source is offered as the draft
test("files added for a file whose check waits for them name that file", () => {
  const waits = file("docx", 0);
  const sources = [file("pdf", 1), file("xlsx", 2)];
  const all = [waits, ...sources];
  const ids = new Set(sources.map(({ id }) => id));
  expect(addedDraft(all, ids, waits.id)).toBe(waits);
  expect(addedDraft(all, ids)).toBe(sources[1]);
  expect(addedDraft(sources, ids, waits.id)).toBe(sources[1]);
  expect(addedDraft(all, new Set(), waits.id)).toBeUndefined();
});
