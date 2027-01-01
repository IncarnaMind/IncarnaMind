/**
 * Seeded copy, paste, cut and drag walk across clipboard shapes, paste targets,
 * Note copy-out rules (including walls, pending changes, comments, left-out blocks)
 * and Block/row/column moves. Never touches the system clipboard.
 */
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import {
  GENERATED_MARK,
  IMAGE_NODE,
  PICTURE_NODE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import {
  countNodes,
  dispatchClipboard,
  docVisibleText,
  findTextPos,
  hasNestedList,
  installWalkDom,
  openWalkNote,
  placeCaretAt,
  reloadWalkNote,
  setCellRangeSelection,
  stripIds,
  syntheticClipboard,
  tableDimensions,
} from "../helpers/copyPasteEditor";
import {
  CLIPBOARD_SOURCES,
  type ClipboardFixture,
  type ClipboardSourceKind,
  makeClipboardFixture,
  type PasteLanguage,
  SAMPLE_PNG_DATA_URL,
} from "../helpers/copyPasteFixtures";
import { runCopyOutSeed, runCutDragSeed } from "../helpers/copyPasteNoteWalk";
import { random } from "../helpers/random";

const storeState = vi.hoisted(() => ({
  library: {
    groups: [] as { id: string; name: string; parentId: string | null; keepInside: boolean }[],
    documentWalls: {} as Record<string, { wallId: string; byUser: boolean }>,
  },
  documents: [] as { id: string; contentHash: string; name: string }[],
  minds: [] as { id: string; folderId: string | null }[],
  keptCitationTexts: [],
  settings: { language: "en" as "en" | "zh-CN", user: { authorName: null as string | null } },
  reportError: vi.fn(),
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: { getState: () => storeState },
}));
vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => {} },
  files: { decodePicture: vi.fn() },
}));
vi.mock("../../src/renderer/src/pictureFile", () => ({
  isHeicPicture: () => false,
  preparePicture: vi.fn(async () => ({
    picture: { src: SAMPLE_PNG_DATA_URL, width: 4, height: 4 },
  })),
}));

installWalkDom();

const [FIRST = 1, COUNT = 6] = (process.env.COPY_PASTE_WALK ?? "1:6").split(":").map(Number);
if (!Number.isSafeInteger(FIRST) || FIRST < 0 || !Number.isSafeInteger(COUNT) || COUNT < 1) {
  throw new Error('COPY_PASTE_WALK must be "<first seed>:<count>"');
}
const SEEDS = Array.from({ length: COUNT }, (_, index) => FIRST + index);
const WALK_TIMEOUT = 60_000 + COUNT * 2_000;

type PasteTargetKind =
  | "empty-note"
  | "mid-sentence"
  | "list"
  | "table-cell"
  | "selected-cells"
  | "heading"
  | "code-block"
  | "over-selection"
  | "pending-ai-change";

const PASTE_TARGETS: readonly PasteTargetKind[] = [
  "empty-note",
  "mid-sentence",
  "list",
  "table-cell",
  "selected-cells",
  "heading",
  "code-block",
  "over-selection",
  "pending-ai-change",
];

interface TargetSetup {
  content: JSONContent;
  /** Words before the paste point that must remain untouched. */
  keepBefore: string[];
  /** Words after the paste point that must remain untouched. */
  keepAfter: string[];
  /** Words replaced by the paste (must disappear after paste). */
  replaced?: string;
  select: (editor: ReturnType<typeof openWalkNote>["editor"]) => void;
}

function buildTarget(target: PasteTargetKind, lang: PasteLanguage): TargetSetup {
  const before = lang === "en" ? "ANCHOR_BEFORE" : "前段锚点词";
  const after = lang === "en" ? "ANCHOR_AFTER" : "后段锚点词";
  const cut = lang === "en" ? "REPLACE_ME" : "待替换文字";

  switch (target) {
    case "empty-note":
      return {
        content: { type: "doc", content: [{ type: "heading", attrs: { level: 1 } }] },
        keepBefore: [],
        keepAfter: [],
        select: (editor) => placeCaretAt(editor, 1),
      };
    case "mid-sentence":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `${before}  ${after}` }],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, `${before} `);
          if (!hit) throw new Error("mid-sentence anchor missing");
          placeCaretAt(editor, hit.to);
        },
      };
    case "list":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [{ type: "paragraph", content: [{ type: "text", text: `${before} ` }] }],
                },
                {
                  type: "listItem",
                  content: [{ type: "paragraph", content: [{ type: "text", text: after }] }],
                },
              ],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, `${before} `);
          if (!hit) throw new Error("list anchor missing");
          placeCaretAt(editor, hit.to);
        },
      };
    case "table-cell":
      return {
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: before }] },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableHeader",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "H1" }] }],
                    },
                    {
                      type: "tableHeader",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "H2" }] }],
                    },
                  ],
                },
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      content: [{ type: "paragraph" }],
                    },
                    {
                      type: "tableCell",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "C2" }] }],
                    },
                  ],
                },
              ],
            },
            { type: "paragraph", content: [{ type: "text", text: after }] },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const cells: number[] = [];
          editor.state.doc.descendants((node, pos) => {
            if (node.type.name === "tableCell") cells.push(pos);
          });
          placeCaretAt(editor, (cells[0] ?? 1) + 2);
        },
      };
    case "selected-cells":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: before }],
            },
            {
              type: "table",
              content: [
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableHeader",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "C1" }] }],
                    },
                    {
                      type: "tableHeader",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "C2" }] }],
                    },
                  ],
                },
                {
                  type: "tableRow",
                  content: [
                    {
                      type: "tableCell",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "X1" }] }],
                    },
                    {
                      type: "tableCell",
                      content: [{ type: "paragraph", content: [{ type: "text", text: "X2" }] }],
                    },
                  ],
                },
              ],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: after }],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          if (!setCellRangeSelection(editor, 2, 3)) {
            throw new Error("failed to select cells");
          }
        },
      };
    case "heading":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [{ type: "text", text: `${before} ` }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: after }],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, `${before} `);
          if (!hit) throw new Error("heading anchor missing");
          placeCaretAt(editor, hit.to);
        },
      };
    case "code-block":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: before }],
            },
            {
              type: "codeBlock",
              content: [{ type: "text", text: "let a = 1;\n" }],
            },
            {
              type: "paragraph",
              content: [{ type: "text", text: after }],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, "let a = 1;\n");
          if (!hit) throw new Error("code block anchor missing");
          placeCaretAt(editor, hit.to);
        },
      };
    case "over-selection":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `${before} ${cut} ${after}` }],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        replaced: cut,
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, cut);
          if (!hit) throw new Error("selection target missing");
          editor.commands.setTextSelection(hit);
        },
      };
    case "pending-ai-change":
      return {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: `${before} ` },
                {
                  type: "text",
                  text: "OLD_PROPOSAL",
                  marks: [
                    {
                      type: PROPOSAL_DELETE_MARK,
                      attrs: { id: "prop-1", request: "req-1", target: null },
                    },
                  ],
                },
                {
                  type: "text",
                  text: "NEW_AI_WORDS",
                  marks: [
                    { type: GENERATED_MARK },
                    {
                      type: PROPOSAL_INSERT_MARK,
                      attrs: { id: "prop-1", request: "req-1", target: null },
                    },
                  ],
                },
                { type: "text", text: ` ${after}` },
              ],
            },
          ],
        },
        keepBefore: [before],
        keepAfter: [after],
        select: (editor) => {
          const hit = findTextPos(editor.state.doc, "NEW_AI_WORDS");
          if (!hit) throw new Error("pending proposal anchor missing");
          // Caret right in the middle of the pending AI insertion.
          placeCaretAt(editor, hit.from + 6);
        },
      };
  }
}

async function pasteFixture(
  note: ReturnType<typeof openWalkNote>,
  fixture: ClipboardFixture,
): Promise<void> {
  const files = fixture.picture
    ? [
        new File([Buffer.from(fixture.picture.bytes)], fixture.picture.name, {
          type: fixture.picture.type,
        }),
      ]
    : [];
  const data = syntheticClipboard(
    {
      ...(fixture.html !== undefined && { "text/html": fixture.html }),
      "text/plain": fixture.text,
    },
    files,
  );
  dispatchClipboard(note.editor, "paste", data);
  if (fixture.picture) {
    // Picture insertion runs asynchronously after preparePicture resolves.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function checkTokenOrder(text: string, tokens: readonly string[]): string | null {
  let cursor = 0;
  for (const token of tokens) {
    const clean = token.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const at = text.indexOf(clean, cursor);
    if (at < 0) {
      const anywhere = text.indexOf(clean);
      return anywhere < 0
        ? `missing token "${clean}"`
        : `out-of-order token "${clean}" (at ${anywhere}, expected >= ${cursor})`;
    }
    const second = text.indexOf(clean, at + clean.length);
    if (second >= 0 && clean.length >= 6) {
      return `duplicated token "${clean}"`;
    }
    cursor = at + clean.length;
  }
  return null;
}

describe("paste-in seeded walk (Steps 2 & 3)", () => {
  test("all clipboard sources x paste targets hold paste invariants", {
    timeout: WALK_TIMEOUT,
  }, async () => {
    const findings: string[] = [];
    const networkCalls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      networkCalls.push(String(input));
      return Promise.reject(new Error("Unexpected network request during paste"));
    }) as typeof fetch;

    try {
      for (const seed of SEEDS) {
        const rng = random(seed * 97 + 13);
        const lang: PasteLanguage = seed % 2 === 1 ? "en" : "zh-CN";
        // For every seed, exercise every source on empty-note + a seeded target,
        // and cover every target across the seed's sources.
        const targetsShuffled = [...PASTE_TARGETS];
        for (let i = targetsShuffled.length - 1; i > 0; i--) {
          const j = Math.floor(rng.next() * (i + 1));
          const a = targetsShuffled[i];
          const b = targetsShuffled[j];
          if (a !== undefined && b !== undefined) {
            targetsShuffled[i] = b;
            targetsShuffled[j] = a;
          }
        }

        const pairs: { source: ClipboardSourceKind; target: PasteTargetKind }[] = [];
        for (let i = 0; i < CLIPBOARD_SOURCES.length; i++) {
          const source = CLIPBOARD_SOURCES[i];
          if (!source) continue;
          pairs.push({ source, target: "empty-note" });
          const otherTarget = targetsShuffled[i % targetsShuffled.length];
          if (otherTarget && otherTarget !== "empty-note") {
            pairs.push({ source, target: otherTarget });
          }
        }

        for (const { source, target } of pairs) {
          const label = `seed=${seed} lang=${lang} source=${source} target=${target}`;
          const fixture = makeClipboardFixture(
            seed * 1009 + CLIPBOARD_SOURCES.indexOf(source) * 31 + PASTE_TARGETS.indexOf(target),
            source,
            lang,
          );
          const setup = buildTarget(target, lang);
          const note = openWalkNote({ content: setup.content });
          try {
            const beforeJson = stripIds(note.editor.state.doc.toJSON());
            setup.select(note.editor);

            const netBefore = networkCalls.length;
            await pasteFixture(note, fixture);
            if (networkCalls.length > netBefore) {
              findings.push(
                `${label}: network request made (${networkCalls.slice(netBefore).join(", ")})`,
              );
            }

            note.editor.state.doc.check();
            const afterText = docVisibleText(note.editor.state.doc);
            const afterJson = stripIds(note.editor.state.doc.toJSON());

            // 1. Forbidden invisible/disallowed content never enters.
            // Inside a code block, raw Markdown syntax is pasted literally by design.
            const serialized = JSON.stringify(afterJson);
            if (!(source === "markdown-plain" && target === "code-block")) {
              for (const bad of fixture.forbidden) {
                if (afterText.includes(bad) || serialized.includes(bad)) {
                  findings.push(`${label}: forbidden content carried in: "${bad}"`);
                }
              }
            }
            // No 1x1 tracking pixel (neither remote nor data-URL) may become an image node.
            if (source === "web-page") {
              const images =
                countNodes(note.editor.state.doc, PICTURE_NODE) +
                countNodes(note.editor.state.doc, IMAGE_NODE);
              if (images > 0) {
                findings.push(
                  `${label}: web page tracking/foreign image became ${images} image node(s)`,
                );
              }
            }

            // 2. Words before and after untouched; replaced selection gone.
            for (const keep of [...setup.keepBefore, ...setup.keepAfter]) {
              if (!afterText.includes(keep)) {
                findings.push(
                  `${label}: surrounding anchor lost: "${keep}" (afterText="${afterText.slice(0, 200)}")`,
                );
              }
            }
            if (setup.replaced && !fixture.expectPicture && afterText.includes(setup.replaced)) {
              findings.push(`${label}: selected text was not replaced: "${setup.replaced}"`);
            }

            // 3. Visible words & numbers check (code-block pastes plain text, selected-cells may clip table).
            if (fixture.expectPicture) {
              if (countNodes(note.editor.state.doc, PICTURE_NODE) < 1) {
                findings.push(`${label}: pasted picture missing`);
              }
            } else if (target === "code-block") {
              for (const num of fixture.expectedNumbers) {
                if (!afterText.includes(num)) {
                  findings.push(`${label}: number lost in code block: "${num}"`);
                }
              }
            } else if (target !== "selected-cells") {
              const orderErr = checkTokenOrder(afterText, fixture.expectedTokens);
              if (orderErr) findings.push(`${label}: ${orderErr}`);
              for (const num of fixture.expectedNumbers) {
                if (!afterText.includes(num)) {
                  findings.push(`${label}: number not preserved as shown: "${num}"`);
                }
              }
            }

            // 4. Structural invariants on empty-note (full block-level paste).
            if (target === "empty-note") {
              if (fixture.expectTable) {
                const tables = tableDimensions(note.editor.state.doc);
                const t = tables[0];
                if (!t) {
                  findings.push(`${label}: expected table, got none`);
                } else if (
                  t.rows !== fixture.expectTable.rows ||
                  t.cols !== fixture.expectTable.cols
                ) {
                  findings.push(
                    `${label}: table shape ${t.rows}x${t.cols}, expected ${fixture.expectTable.rows}x${fixture.expectTable.cols}`,
                  );
                } else if (fixture.expectTable.hasMerged && !t.hasMerged) {
                  findings.push(`${label}: merged cell colspan/rowspan lost`);
                }
              }
              if (fixture.expectNestedList && !hasNestedList(note.editor.state.doc)) {
                findings.push(`${label}: nested list levels lost`);
              }
              if (fixture.expectCodeBlock && countNodes(note.editor.state.doc, "codeBlock") < 1) {
                findings.push(`${label}: code block lost`);
              }
              if (fixture.expectMath && countNodes(note.editor.state.doc, "inlineMath") < 1) {
                findings.push(`${label}: KaTeX formula lost`);
              }
            }

            // 4b. Plain-text inline Markdown marks & literal-sign preservation.
            if (fixture.expectInlineMarks) {
              if (target === "code-block") {
                if (!afterText.includes(fixture.text.split("\n")[0] ?? "")) {
                  findings.push(`${label}: code block did not keep raw inline Markdown text`);
                }
              } else if (target !== "selected-cells") {
                for (const expected of fixture.expectInlineMarks) {
                  let found = false;
                  note.editor.state.doc.descendants((node) => {
                    if (
                      node.isText &&
                      node.text?.includes(expected.text) &&
                      node.marks.some((m) => m.type.name === expected.mark)
                    ) {
                      found = true;
                    }
                  });
                  if (!found) {
                    findings.push(`${label}: missing ${expected.mark} mark on "${expected.text}"`);
                  }
                }
              }
            }
            if (fixture.expectNoInlineMarks && target !== "selected-cells") {
              const forbiddenMarks = new Set(["bold", "italic", "strike", "code", "highlight"]);
              const marker = fixture.expectedTokens[0] ?? "";
              note.editor.state.doc.descendants((node) => {
                if (
                  node.isText &&
                  fixture.expectedTokens.some((tok) => tok !== marker && node.text?.includes(tok))
                ) {
                  const hit = node.marks.find((m) => forbiddenMarks.has(m.type.name));
                  if (hit) {
                    findings.push(
                      `${label}: literal sign text "${node.text}" unexpectedly got ${hit.type.name} mark`,
                    );
                  }
                }
              });
            }

            // 5. Pending AI change: pasted words must not inherit proposalInsert/proposalDelete marks.
            if (target === "pending-ai-change" && fixture.expectedNumbers[0]) {
              const sample = fixture.expectedNumbers[0];
              note.editor.state.doc.descendants((node) => {
                if (node.isText && node.text?.includes(sample)) {
                  const hasProposal = node.marks.some(
                    (m) =>
                      m.type.name === PROPOSAL_INSERT_MARK || m.type.name === PROPOSAL_DELETE_MARK,
                  );
                  if (hasProposal) {
                    findings.push(
                      `${label}: pasted text "${sample}" inherited pending AI proposal mark`,
                    );
                  }
                }
              });
            }

            // 6. Restart persistence (Yjs encode -> fresh Y.Doc -> fresh Editor reads identically).
            const reloaded = reloadWalkNote(note);
            try {
              const reloadedJson = stripIds(reloaded.editor.state.doc.toJSON());
              if (JSON.stringify(reloadedJson) !== JSON.stringify(afterJson)) {
                findings.push(`${label}: reloaded Note differs after restart`);
              }
            } finally {
              reloaded.destroy();
            }

            // 7. Undo takes the whole paste back, Redo brings it again.
            if (fixture.twoStepUndo && target !== "code-block") {
              note.editor.commands.undo();
              if (source === "plain-inline-marks" && target !== "selected-cells") {
                const rawFirstLine = fixture.text.split("\n")[0] ?? "";
                if (!docVisibleText(note.editor.state.doc).includes(rawFirstLine)) {
                  findings.push(
                    `${label}: first Undo did not restore raw clipboard text "${rawFirstLine}"`,
                  );
                }
              }
              note.editor.commands.undo();
              const undoneJson = stripIds(note.editor.state.doc.toJSON());
              if (JSON.stringify(undoneJson) !== JSON.stringify(beforeJson)) {
                findings.push(`${label}: two-step Undo did not restore Note before Markdown paste`);
              }
              note.editor.commands.redo();
              note.editor.commands.redo();
              const redoneJson = stripIds(note.editor.state.doc.toJSON());
              if (JSON.stringify(redoneJson) !== JSON.stringify(afterJson)) {
                findings.push(`${label}: Redo did not restore Markdown paste`);
              }
            } else {
              note.editor.commands.undo();
              const undoneJson = stripIds(note.editor.state.doc.toJSON());
              if (JSON.stringify(undoneJson) !== JSON.stringify(beforeJson)) {
                findings.push(
                  `${label}: one Undo did not take the whole paste back (before=${JSON.stringify(beforeJson)} after=${JSON.stringify(afterJson)} undone=${JSON.stringify(undoneJson)})`,
                );
              }
              note.editor.commands.redo();
              const redoneJson = stripIds(note.editor.state.doc.toJSON());
              if (JSON.stringify(redoneJson) !== JSON.stringify(afterJson)) {
                findings.push(`${label}: Redo did not bring the paste back`);
              }
            }
          } catch (error) {
            findings.push(`${label}: threw ${(error as Error).message}`);
          } finally {
            note.destroy();
          }
        }
      }
    } finally {
      globalThis.fetch = origFetch;
    }

    expect(findings).toEqual([]);
  });
});

describe("copy-out seeded walk (Step 4)", () => {
  test("whole Note and shaped selections hold copy-out and wall rules", {
    timeout: WALK_TIMEOUT,
  }, () => {
    const findings: string[] = [];
    for (const seed of SEEDS) {
      findings.push(...runCopyOutSeed(seed, storeState));
    }
    expect(findings).toEqual([]);
  });
});

describe("cut, paste and drag seeded walk (Step 5)", () => {
  test("Blocks, table rows and columns move inside one Note and between two with one Undo", {
    timeout: WALK_TIMEOUT,
  }, () => {
    const findings: string[] = [];
    for (const seed of SEEDS) {
      findings.push(...runCutDragSeed(seed, storeState));
    }
    expect(findings).toEqual([]);
  });
});

describe("paste regressions", () => {
  test("pasting a table into a line with underscores leaves surrounding underscores untouched", () => {
    const note = openWalkNote({
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "PREFIX_ONE_TWO SUFFIX_THREE" }] },
        ],
      },
    });
    try {
      const hit = findTextPos(note.editor.state.doc, "PREFIX_ONE");
      if (!hit) throw new Error("anchor missing");
      placeCaretAt(note.editor, hit.to);
      dispatchClipboard(
        note.editor,
        "paste",
        syntheticClipboard({
          "text/html": "<table><tr><td>A</td><td>B</td></tr></table>",
          "text/plain": "A\tB",
        }),
      );
      expect(docVisibleText(note.editor.state.doc)).toContain("_TWO SUFFIX_THREE");
    } finally {
      note.destroy();
    }
  });

  test("pasting a picture into an empty new Note keeps its H1 title and undoes in one step", async () => {
    const note = openWalkNote({
      content: { type: "doc", content: [{ type: "heading", attrs: { level: 1 } }] },
    });
    try {
      const before = stripIds(note.editor.state.doc.toJSON());
      placeCaretAt(note.editor, 1);
      await pasteFixture(note, makeClipboardFixture(1, "picture", "en"));
      expect(note.editor.state.doc.firstChild?.type.name).toBe("heading");
      expect(countNodes(note.editor.state.doc, PICTURE_NODE)).toBe(1);
      note.editor.commands.undo();
      expect(stripIds(note.editor.state.doc.toJSON())).toEqual(before);
    } finally {
      note.destroy();
    }
  });
});
