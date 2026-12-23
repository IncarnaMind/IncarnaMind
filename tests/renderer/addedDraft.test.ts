import { expect, test } from "vitest";
import type { Document, DocumentKind } from "../../src/core/api";
import { addedDraft, addedToPick, linkedDraft } from "../../src/renderer/src/addedDraft";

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

// protects=#4992 and #5023: PDFs beside one workbook, with no Word file or deck among them, and several Word files, whatever is beside them, let the User pick which of the files just added to check; fails_when=the workbook or one of the Word files is guessed, several Word files get no Check, a picture is listed, or any other add asks for a pick
test.each<{ added: DocumentKind[]; listed: string[] }>([
  { added: ["pdf", "xlsx"], listed: ["pdf-0", "xlsx-1"] },
  {
    added: ["pdf", "pdf", "xlsx", "csv", "image"],
    listed: ["pdf-0", "pdf-1", "xlsx-2", "csv-3"],
  },
  { added: ["docx", "docx"], listed: ["docx-0", "docx-1"] },
  {
    added: ["docx", "image", "docx", "pdf", "xlsx"],
    listed: ["docx-0", "docx-2", "pdf-3", "xlsx-4"],
  },
  { added: ["docx", "pdf", "pdf"], listed: [] },
  { added: ["pptx", "pptx"], listed: [] },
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

// protects=a PDF added by itself after a file the page offers to check leaves the choice to the User, the newest first, whatever comes later; fails_when=the first file is still guessed though the PDF is what came to be checked, or sources added together with or before the draft ask for a pick
test("a PDF added by itself after a draft leaves none guessed", () => {
  const contract = file("docx", 0);
  const quote = file("pdf", 1);
  const terms = file("pdf", 2);
  const all = [contract, quote, terms, file("image", 3)];
  const picked = (...adds: Document[][]) => {
    const sets = adds.map((add) => new Set(add.map(({ id }) => id)));
    const ids = new Set(sets.flatMap((add) => [...add]));
    return {
      draft: addedDraft(all, ids, null, sets)?.id,
      files: addedToPick(all, ids, sets).map(({ id }) => id),
    };
  };
  const two = { draft: undefined, files: ["pdf-1", "docx-0"] };
  expect(picked([contract], [quote])).toEqual(two);
  expect(picked([contract], [quote], [terms])).toEqual({
    draft: undefined,
    files: ["pdf-2", "pdf-1", "docx-0"],
  });
  expect(picked([contract, file("image", 3)], [quote])).toEqual(two);
  for (const adds of [[[quote], [contract]], [[contract], [quote, terms]], [[contract, quote]]])
    expect(picked(...adds)).toEqual({ draft: "docx-0", files: [] });
  const ids = new Set(["pdf-1"]);
  expect(addedDraft(all, ids, contract.id, [ids])).toBe(contract);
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

// protects=a new Linked folder offers its one draft's check, named once the folder's files are all listed and the draft is read, by the rule of an add (#4972); fails_when=the file named changes while files come in, one of two drafts is guessed, a file from elsewhere counts, or a draft nobody can read yet is offered
test("a Linked folder's draft is offered once its files are listed and it is read", () => {
  const inFolder = (kind: DocumentKind, n: number, status = "ready") =>
    ({ ...file(kind, n), linkedFolderId: "bikes", status }) as Document;
  const draft = inFolder("docx", 0);
  const sources = [inFolder("pdf", 1, "queued"), inFolder("xlsx", 2)];
  const all = [file("docx", 99), draft, ...sources];
  const linked = { id: "bikes", status: "watching" } as const;
  const ids = new Set([draft, ...sources].map(({ id }) => id));
  expect(linkedDraft(all, linked)).toEqual({ file: draft, ids });
  expect(linkedDraft(all, { ...linked, status: "scanning" })).toBeNull();
  expect(linkedDraft([inFolder("docx", 0, "extracting"), ...sources], linked)).toBeNull();
  expect(linkedDraft([...all, inFolder("docx", 3)], linked)).toBeNull();
  expect(linkedDraft(all, undefined)).toBeNull();
});
