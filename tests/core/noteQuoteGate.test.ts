import { expect, test } from "vitest";
import * as Y from "yjs";
import { createNoteQuoteGate } from "../../src/core/agents/noteQuoteGate";
import { createElement } from "../../src/core/answers/blocks";
import { FORMULA_VERSION } from "../../src/shared/formula";

const citation = {
  documentId: "private",
  documentName: "Private source",
  contentHash: "h",
  passageId: "p",
  quote: "Secret value",
  check: "found",
  checkReason: null,
  location: { kind: "page", from: 1, to: 1 },
  pageFrom: 1,
  pageTo: 1,
};
const figure = {
  label: "Clause",
  formula: "",
  inputs: [],
  value: "Secret value",
  unit: { kind: "plain" },
  approximate: false,
  shown: "Secret value",
  show: { language: "en", as: null, decimals: null, scale: null },
  literals: [],
  engine: FORMULA_VERSION,
  written: null,
  workbook: {
    cell: {
      sheet: "S",
      ref: "A1",
      label: "Clause",
      formula: "",
      value: "Secret value",
      input: null,
    },
    steps: [],
    formulaCells: 0,
    moreInputs: 0,
    saved: "Secret value",
    savedShown: "Secret value",
    text: { value: "Secret value", citation },
    changes: [],
    kept: [],
    engine: 1,
  },
};

test.each(["figure", "chip", "citation"] as const)(
  "gates a %s on the live sentence while keeping a granted Folder",
  (kind) => {
    const y = new Y.Doc();
    const blocks = y.getXmlFragment("content");
    const asked = {
      sentence:
        kind === "figure"
          ? "Before Secret value after."
          : kind === "chip"
            ? "Before \uFFFC after."
            : "Before  after.",
      checkId: "check",
      verdict: "contradicted" as const,
      quote: "Open evidence",
    };
    const mark = {
      type: "claimCheck",
      attrs: {
        id: "check",
        request: "r",
        action: "check-against-documents",
        state: "contradicted",
        text: asked.sentence,
        evidence: { documentId: "open", contentHash: "o", quote: asked.quote },
        versions: [{ documentId: "open", contentHash: "o" }],
        excluded: [],
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const atom =
      kind === "figure"
        ? { type: "calculatedFigure", attrs: { id: "fig", figure } }
        : kind === "chip"
          ? { type: "documentChip", attrs: { documentId: "private", name: "Private source" } }
          : { type: "citation", attrs: citation };
    blocks.insert(0, [
      createElement({
        type: "paragraph",
        attrs: { id: "line" },
        content: [
          { type: "text", text: "Before ", marks: [mark] },
          atom,
          { type: "text", text: " after.", marks: [mark] },
        ],
      }),
    ]);
    const docs = [
      { id: "private", name: "Private source", contentHash: "h" },
      { id: "open", name: "Open", contentHash: "o" },
    ];
    let granted = false;
    let language: "en" | "zh-CN" = "en";
    const g = createNoteQuoteGate({
      liveDocuments: () => docs,
      readableDocumentIds: () => docs.filter((d) => d.id === "open" || granted).map((d) => d.id),
      mayRecheckIn: (_, id) => id !== "private",
      walledFolderName: () => "Vault",
      hasWallOutside: () => true,
      language: () => language,
      peekMind: (_, f) => f(blocks),
    });
    const hidden = g.sentenceGateFor("pair", "note", [asked])[0];
    expect(hidden?.sentence).toContain("Kept inside Vault");
    expect(hidden?.sentence).not.toContain("Secret value");
    expect(hidden?.quote).toBeUndefined();
    const { checkId: _checkId, quote: _quote, ...byWords } = asked;
    const hiddenByWords = g.sentenceGateFor("pair", "note", [byWords])[0];
    expect(hiddenByWords?.sentence).toContain("Before");
    expect(hiddenByWords?.sentence).toContain("Kept inside Vault");
    expect(hiddenByWords?.sentence).not.toContain("Secret value");
    const hiddenAfterMarkChanged = g.sentenceGateFor("pair", "note", [
      { ...byWords, checkId: "old" },
    ])[0];
    expect(hiddenAfterMarkChanged?.sentence).toBe(hiddenByWords?.sentence);
    language = "zh-CN";
    expect(g.sentenceGateFor("pair", "note", [asked])[0]?.sentence).toContain("仅在“Vault”内使用");
    granted = true;
    expect(g.sentenceGateFor("pair", "note", [asked])[0]).toEqual(asked);
    y.destroy();
  },
);

test("gates a Citation after the full stop when the request locates the sentence by its words", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  blocks.insert(0, [
    createElement({
      type: "paragraph",
      attrs: { id: "line" },
      content: [
        { type: "text", text: "A sentence." },
        { type: "citation", attrs: citation },
      ],
    }),
  ]);
  const g = createNoteQuoteGate({
    liveDocuments: () => [{ id: "private", name: "Private source", contentHash: "h" }],
    readableDocumentIds: () => [],
    mayRecheckIn: () => false,
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, f) => f(blocks),
  });
  const [safe] = g.sentenceGateFor("pair", "note", [
    { sentence: "A sentence.", verdict: "not-found" },
  ]);
  expect(safe?.sentence).toContain("Kept inside Vault");
  y.destroy();
});

test("does not send stale checked words after the figure was removed", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const old = "Before Secret value after.";
  const mark = {
    type: "claimCheck",
    attrs: {
      id: "check",
      request: "r",
      action: "check-against-documents",
      state: "contradicted",
      text: old,
      versions: [],
      excluded: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  };
  blocks.insert(0, [
    createElement({
      type: "paragraph",
      attrs: { id: "line" },
      content: [{ type: "text", text: "Before updated after.", marks: [mark] }],
    }),
  ]);
  const g = createNoteQuoteGate({
    liveDocuments: () => [{ id: "private", name: "Private source", contentHash: "h" }],
    readableDocumentIds: () => [],
    mayRecheckIn: () => false,
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, f) => f(blocks),
  });
  const [safe] = g.sentenceGateFor("pair", "note", [
    { sentence: old, checkId: "check", verdict: "contradicted" },
  ]);
  expect(safe?.sentence).not.toContain("Secret value");
  y.destroy();
});

test("a missing sentence is retained only when the pairing can see every Document", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  let granted = false;
  const g = createNoteQuoteGate({
    liveDocuments: () => [{ id: "private", name: "Private source", contentHash: "h" }],
    readableDocumentIds: () => (granted ? ["private"] : []),
    mayRecheckIn: () => false,
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    hasUnreadableWall: () => !granted,
    peekMind: (_, f) => f(blocks),
  });
  const asked = {
    sentence: "The old sentence.",
    checkId: "gone",
    verdict: "contradicted" as const,
    quote: "Private evidence",
  };
  expect(g.sentenceGateFor("pair", "note", [asked])[0]?.sentence).toBe("Kept inside its Folder");
  granted = true;
  expect(g.sentenceGateFor("pair", "note", [asked])[0]).toEqual(asked);
  y.destroy();
});

test("an ambiguous sentence by words is withheld if any matching sentence holds a walled figure", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const words = "Before Secret value after.";
  const mark = (id: string) => ({
    type: "claimCheck",
    attrs: {
      id,
      request: "r",
      action: "check-against-documents",
      state: "contradicted",
      text: words,
      versions: [],
      excluded: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  blocks.insert(0, [
    createElement({
      type: "paragraph",
      attrs: { id: "private-line" },
      content: [
        { type: "text", text: "Before ", marks: [mark("private-check")] },
        { type: "calculatedFigure", attrs: { id: "figure", figure } },
        { type: "text", text: " after.", marks: [mark("private-check")] },
      ],
    }),
    createElement({
      type: "paragraph",
      attrs: { id: "open-line" },
      content: [{ type: "text", text: words, marks: [mark("open-check")] }],
    }),
  ]);
  const g = createNoteQuoteGate({
    liveDocuments: () => [{ id: "private", name: "Private source", contentHash: "h" }],
    readableDocumentIds: () => [],
    mayRecheckIn: () => false,
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, f) => f(blocks),
  });
  const [safe] = g.sentenceGateFor("pair", "note", [{ sentence: words, verdict: "not-found" }]);
  expect(safe?.sentence).not.toContain("Secret value");
  y.destroy();
});

test("keeps an open inline node when another figure is withheld", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const sentence = "Before Secret value and \uFFFC after.";
  const mark = {
    type: "claimCheck",
    attrs: {
      id: "check",
      request: "r",
      action: "check-against-documents",
      state: "contradicted",
      text: sentence,
      versions: [],
      excluded: [],
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  };
  blocks.insert(0, [
    createElement({
      type: "paragraph",
      attrs: { id: "line" },
      content: [
        { type: "text", text: "Before ", marks: [mark] },
        { type: "calculatedFigure", attrs: { id: "figure", figure } },
        { type: "text", text: " and ", marks: [mark] },
        { type: "documentChip", attrs: { documentId: "open", name: "Open source" } },
        { type: "text", text: " after.", marks: [mark] },
      ],
    }),
  ]);
  const g = createNoteQuoteGate({
    liveDocuments: () => [
      { id: "private", name: "Private source", contentHash: "h" },
      { id: "open", name: "Open source", contentHash: "o" },
    ],
    readableDocumentIds: () => ["open"],
    mayRecheckIn: (_, id) => id === "open",
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, f) => f(blocks),
  });
  const [safe] = g.sentenceGateFor("pair", "note", [
    { sentence, checkId: "check", verdict: "contradicted" },
  ]);
  expect(safe?.sentence).toContain("\uFFFC");
  expect(safe?.sentence).toContain("Kept inside Vault");
  y.destroy();
});
