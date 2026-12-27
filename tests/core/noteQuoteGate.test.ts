import { expect, test } from "vitest";
import * as Y from "yjs";
import { formatFixRequest } from "../../src/core/agents/noteAskFix";
import { createNoteQuoteGate } from "../../src/core/agents/noteQuoteGate";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { FORMULA_VERSION } from "../../src/shared/formula";

type JSONContent = NodeJSON;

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

const openMark = (words: string, id = "open-check", file = false) => ({
  type: "claimCheck",
  attrs: {
    id,
    request: "r",
    action: "check-against-documents",
    state: "contradicted",
    text: words,
    evidence: { documentId: "open", contentHash: "o", quote: "Open evidence" },
    versions: [{ documentId: "open", contentHash: "o" }],
    excluded: [],
    checkedAt: "2026-01-01T00:00:00.000Z",
    ...(file && { judgedWith: { file: "file-hash" } }),
  },
});

const openGate = (blocks: Y.XmlFragment) =>
  createNoteQuoteGate({
    liveDocuments: () => [
      { id: "open", name: "Open", contentHash: "o" },
      { id: "private", name: "Private", contentHash: "h" },
    ],
    readableDocumentIds: () => ["open"],
    mayRecheckIn: (_, id) => id === "open",
    walledFolderName: () => "Vault",
    hasWallOutside: () => true,
    peekMind: (_, f) => f(blocks),
  });

const runOpenRequest = (content: JSONContent[], words: string, id = "open-check") => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  blocks.insert(0, content.map(createElement));
  const gate = openGate(blocks);
  const asked = {
    sentence: words,
    checkId: id,
    verdict: "contradicted" as const,
    quote: "Open evidence",
  };
  const safe = gate.sentenceGateFor("pair", "note", [asked])[0];
  const request = formatFixRequest({ language: "en", sentences: [asked] }, (sentences) =>
    gate.sentenceGateFor("pair", "note", sentences),
  );
  y.destroy();
  return { safe, request };
};

test.each([
  {
    name: "bold and italic",
    words: "The bold line.",
    nodes: [
      { type: "text", text: "The ", marks: [openMark("The bold line.")] },
      {
        type: "text",
        text: "bold",
        marks: [openMark("The bold line."), { type: "bold" }, { type: "italic" }],
      },
      { type: "text", text: " line.", marks: [openMark("The bold line.")] },
    ],
  },
  {
    name: "non-breaking spaces",
    words: "The open line.",
    nodes: [{ type: "text", text: "The\u00a0open line.", marks: [openMark("The open line.")] }],
  },
  {
    name: "citation between words",
    words: "Before after.",
    nodes: [
      { type: "text", text: "Before ", marks: [openMark("Before after.")] },
      {
        type: "citation",
        attrs: { ...citation, documentId: "open", documentName: "Open", contentHash: "o" },
      },
      { type: "text", text: " after.", marks: [openMark("Before after.")] },
    ],
  },
  {
    name: "open document chip",
    words: "Before after.",
    nodes: [
      { type: "text", text: "Before ", marks: [openMark("Before after.")] },
      { type: "documentChip", attrs: { documentId: "open", name: "Open" } },
      { type: "text", text: " after.", marks: [openMark("Before after.")] },
    ],
  },
  {
    name: "Chinese",
    words: "这是 一句。",
    nodes: [{ type: "text", text: "这是\u00a0一句。", marks: [openMark("这是 一句。")] }],
  },
  {
    name: "emoji before the sentence",
    words: "Second line.",
    nodes: [
      { type: "text", text: "😀 First. " },
      { type: "text", text: "Second line.", marks: [openMark("Second line.")] },
    ],
  },
  {
    name: "equal sentences",
    words: "Same line.",
    nodes: [
      { type: "text", text: "Same line. " },
      { type: "text", text: "Same line.", marks: [openMark("Same line.")] },
    ],
  },
  {
    name: "superscript",
    words: "Area is 4².",
    nodes: [
      { type: "text", text: "Area is 4", marks: [openMark("Area is 4².")] },
      { type: "text", text: "2", marks: [openMark("Area is 4²."), { type: "superscript" }] },
      { type: "text", text: ".", marks: [openMark("Area is 4².")] },
    ],
  },
] as { name: string; words: string; nodes: JSONContent[] }[])(
  "keeps the exact open request for $name",
  ({ words, nodes }) => {
    const { safe, request } = runOpenRequest(
      [{ type: "paragraph", attrs: { id: "open-line" }, content: nodes }],
      words,
    );
    expect(safe?.sentence).toBe(words);
    expect(safe?.quote).toBe("Open evidence");
    expect(request).toContain(`“${words}”`);
  },
);

test("sends current open words after an edit", () => {
  const { safe, request } = runOpenRequest(
    [
      {
        type: "paragraph",
        attrs: { id: "open-line" },
        content: [{ type: "text", text: "Current words.", marks: [openMark("Earlier words.")] }],
      },
    ],
    "Earlier words.",
  );
  expect(safe?.sentence).toBe("Current words.");
  expect(safe?.quote).toBe("Open evidence");
  expect(request).toContain("“Current words.”");
});

test.each([false, true])("checks every cell of a file row (withheld: %s)", (withheld) => {
  const words = withheld ? "North | Secret value" : "North | 42";
  const cells: JSONContent[] = [
    {
      type: "tableCell",
      content: [
        {
          type: "paragraph",
          attrs: { id: "first" },
          content: [{ type: "text", text: "North", marks: [openMark(words, "open-check", true)] }],
        },
      ],
    },
    {
      type: "tableCell",
      content: [
        {
          type: "paragraph",
          attrs: { id: "second" },
          content: withheld
            ? [{ type: "calculatedFigure", attrs: { id: "private-figure", figure } }]
            : [{ type: "text", text: "42" }],
        },
      ],
    },
  ];
  const { safe, request } = runOpenRequest(
    [{ type: "table", attrs: { id: "table" }, content: [{ type: "tableRow", content: cells }] }],
    words,
  );
  expect(safe?.sentence).toBe(withheld ? "North | Kept inside Vault" : words);
  if (withheld) {
    expect(safe?.quote).toBeUndefined();
    expect(request).not.toContain("Secret value");
  } else expect(safe?.quote).toBe("Open evidence");
  expect(request).toContain(withheld ? "North | Kept inside Vault" : words);
});

test.each([false, true])("finds a file row by its words (withheld: %s)", (withheld) => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const words = withheld ? "North | Secret value" : "North | 42";
  blocks.insert(0, [
    createElement({
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "North", marks: [openMark(words, "open-check", true)] },
                  ],
                },
              ],
            },
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: withheld
                    ? [{ type: "calculatedFigure", attrs: { id: "private-figure", figure } }]
                    : [{ type: "text", text: "42" }],
                },
              ],
            },
          ],
        },
      ],
    }),
  ]);
  const safe = openGate(blocks).sentenceGateFor("pair", "note", [
    { sentence: words, verdict: "not-found" },
  ])[0];
  expect(safe?.sentence).toBe(withheld ? "North | Kept inside Vault" : words);
  y.destroy();
});

test("an ambiguous file row by words is withheld if either row holds a walled figure", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const words = "North | Secret value";
  const row = (id: string, value: NodeJSON): NodeJSON => ({
    type: "tableRow",
    content: [
      {
        type: "tableCell",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "North", marks: [openMark(words, id, true)] }],
          },
        ],
      },
      { type: "tableCell", content: [{ type: "paragraph", content: [value] }] },
    ],
  });
  blocks.insert(0, [
    createElement({
      type: "table",
      content: [
        row("open", { type: "text", text: "Secret value" }),
        row("closed", { type: "calculatedFigure", attrs: { id: "private-figure", figure } }),
      ],
    }),
  ]);
  const safe = openGate(blocks).sentenceGateFor("pair", "note", [
    { sentence: words, verdict: "not-found" },
  ])[0];
  expect(safe?.sentence).toBe("North | Kept inside Vault");
  y.destroy();
});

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
  const { quote: _quote, ...unquoted } = asked;
  expect(g.sentenceGateFor("pair", "note", [asked])[0]).toEqual(unquoted);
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

test("an AI given only some Folders gets every word when no Folder is kept inside", () => {
  const y = new Y.Doc();
  const blocks = y.getXmlFragment("content");
  const words = "Rent is Secret value a year.";
  blocks.insert(0, [
    createElement({
      type: "paragraph",
      attrs: { id: "line" },
      content: [
        { type: "text", text: "Rent is ", marks: [openMark(words)] },
        { type: "calculatedFigure", attrs: { id: "private-figure", figure } },
        { type: "text", text: " a year ", marks: [openMark(words)] },
        { type: "citation", attrs: citation },
        { type: "text", text: ".", marks: [openMark(words)] },
      ],
    }),
  ]);
  const gate = createNoteQuoteGate({
    liveDocuments: () => [
      { id: "open", name: "Open", contentHash: "o" },
      { id: "private", name: "Private", contentHash: "h" },
    ],
    readableDocumentIds: () => ["open"],
    mayRecheckIn: () => true,
    walledFolderName: () => null,
    hasWallOutside: () => false,
    peekMind: (_, f) => f(blocks),
  });
  const [cited, gone] = gate.sentenceGateFor("pair", "note", [
    { sentence: words, checkId: "open-check", verdict: "contradicted", quote: "Open evidence" },
    { sentence: "Not in the Note.", verdict: "not-found", quote: "Old quote" },
  ]);
  expect(cited).toEqual({ sentence: words, checkId: "open-check", verdict: "contradicted" });
  expect(gone).toEqual({ sentence: "Not in the Note.", verdict: "not-found" });
  y.destroy();
});
