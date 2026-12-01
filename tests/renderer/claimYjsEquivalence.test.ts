import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorState, type Plugin } from "@tiptap/pm/state";
import type { Decoration, DecorationSet } from "@tiptap/pm/view";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  MIND_CONTENT_FIELD,
} from "../../src/core/api";
import {
  ClaimChecks,
  setClaimEveryResult,
  setClaimInline,
  setClaimRooms,
  shownClaims,
} from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { stubEditorDom } from "../helpers/editorDom";

vi.mock("../../src/renderer/src/core", () => ({
  core: { on: () => () => {} },
  files: {},
}));

const { UncheckedFigures, uncheckedFigureDecorations } = await import(
  "../../src/renderer/src/editor/uncheckedFigures"
);

type DecorationLike = Decoration & {
  type?: { attrs?: Record<string, string>; spec?: { key?: string } };
};

interface DecoSnapshot {
  from: number;
  to: number;
  attrs: Record<string, string> | null;
  key: string | null;
}

function normalizeKey(key: string | null): string | null {
  if (!key) return null;
  // Local DecorationSet.map preserves a widget's original position in its spec key when shifted.
  return key.replace(/^unchecked-figure:\d+:/, "unchecked-figure:");
}

function snapshotDecos(set: DecorationSet | undefined | null): DecoSnapshot[] {
  if (!set) return [];
  return (set.find() as DecorationLike[])
    .map((deco) => ({
      from: deco.from,
      to: deco.to,
      attrs: deco.type?.attrs ?? null,
      key: normalizeKey(deco.type?.spec?.key ?? null),
    }))
    .sort(
      (a, b) =>
        a.from - b.from ||
        a.to - b.to ||
        (a.attrs?.class ?? "").localeCompare(b.attrs?.class ?? "") ||
        (a.key ?? "").localeCompare(b.key ?? ""),
    );
}

function pluginByKey(state: EditorState, prefix: string): Plugin | undefined {
  return state.plugins.find((plugin) => {
    const key = (plugin as unknown as { key?: string }).key;
    return typeof key === "string" && key.startsWith(prefix);
  });
}

function pluginDecos(state: EditorState, prefix: string): DecoSnapshot[] {
  const plugin = pluginByKey(state, prefix);
  const raw = plugin?.props.decorations?.call(plugin, state);
  return snapshotDecos(
    raw && typeof raw === "object" && "find" in raw ? (raw as DecorationSet) : null,
  );
}

function makeCheck(
  id: string,
  text: string,
  state: ClaimCheckAttributes["state"],
  worked = false,
): ClaimCheckAttributes {
  return {
    id,
    request: `req-${id}`,
    action: "check-against-documents",
    state,
    text,
    evidence: null,
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    providerId: null,
    modelId: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-01T00:00:00.000Z",
    ...(worked
      ? {
          parts: [
            {
              span: { start: 0, end: text.length },
              kind: "fact",
              verdict: "supported",
              evidence: [],
              says: null,
              unsupported: null,
              calculation: null,
              workedOut: "Summed Q1 and Q2.",
              reason: null,
              detail: null,
              versions: [],
              excluded: [],
              citedCaseUnchecked: false,
              citedCaseFound: false,
            },
          ],
        }
      : {}),
  };
}

function unsureCitation(word: string): CitationAttributes {
  return {
    passageId: `p-${word}`,
    documentId: "d1",
    documentName: "Scan.pdf",
    contentHash: "h1",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page", from: 1, to: 1 },
    quote: `reported ${word} in the filing`,
    check: "cant-check",
    checkReason: "unsure-word",
    unsure: [word],
  };
}

function assertMatchesFresh(
  editor: Editor,
  inline: boolean,
  rooms: ReadonlyMap<string, number>,
  everyResult: boolean,
  stepLabel: string,
): void {
  const liveState = editor.state;
  const freshEditor = new Editor({
    element: null,
    extensions: [...noteExtensions(), ClaimChecks, UncheckedFigures],
    content: liveState.doc.toJSON(),
  });
  try {
    let freshState = EditorState.create({
      doc: liveState.doc,
      plugins: freshEditor.extensionManager.plugins,
    });
    const fakeView = {
      get state() {
        return freshState;
      },
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        freshState = freshState.apply(tr);
      },
    };
    if (inline) setClaimInline(fakeView as never, true);
    if (rooms.size > 0) setClaimRooms(fakeView as never, rooms);
    if (everyResult) setClaimEveryResult(fakeView as never, true);

    const simplifyClaims = (state: EditorState) =>
      shownClaims(state).map((claim) => ({
        id: claim.check.id,
        from: claim.from,
        to: claim.to,
        sentence: claim.sentence,
        shown: claim.shown,
      }));
    expect(simplifyClaims(liveState), `${stepLabel}: claims`).toEqual(simplifyClaims(freshState));
    expect(pluginDecos(liveState, "claimChecks$"), `${stepLabel}: claim decorations`).toEqual(
      pluginDecos(freshState, "claimChecks$"),
    );
    expect(
      pluginDecos(liveState, "uncheckedFigures$"),
      `${stepLabel}: unchecked-figure decorations`,
    ).toEqual(pluginDecos(freshState, "uncheckedFigures$"));
    // Also cross-check against uncheckedFigureDecorations helper directly.
    expect(
      pluginDecos(liveState, "uncheckedFigures$").length,
      `${stepLabel}: unchecked-figure count`,
    ).toBe(uncheckedFigureDecorations(liveState.doc).length);
  } finally {
    freshEditor.destroy();
  }
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe("Yjs-originated edits preserve claim and unchecked-figure decorations (#3943)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // protects=Undo, Redo, remote Yjs inserts, landing checks and mark removals keep washes, folded inline room padding and unchecked-figure decorations on every untouched block equal to a full rebuild (#3943); fails_when=whole-document Yjs replace steps drop DecorationSet entries outside changed blocks; no_claim=DOM painting.
  test("Undo, Redo, remote insert and check landing keep washes, inline room and unchecked figures intact", () => {
    stubEditorDom();
    const doc = new Y.Doc();
    const aText = "Unsupported opening claim in paragraph a.";
    const cText = "Unsupported third claim citing 61,200 from scan.";
    const initial: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "a" },
          content: [
            {
              type: "text",
              text: aText,
              marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck("chk-a", aText, "unsupported") }],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "b" },
          content: [{ type: "text", text: "Notes." }],
        },
        {
          type: "paragraph",
          attrs: { id: "c" },
          content: [
            {
              type: "text",
              text: cText,
              marks: [{ type: CLAIM_CHECK_MARK, attrs: makeCheck("chk-c", cText, "contradicted") }],
            },
            { type: CITATION_NODE, attrs: unsureCitation("61,200") },
          ],
        },
      ],
    };
    const seed = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks, UncheckedFigures],
    });
    prosemirrorToYXmlFragment(
      seed.schema.nodeFromJSON(initial),
      doc.getXmlFragment(MIND_CONTENT_FIELD),
    );
    seed.destroy();

    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        ClaimChecks,
        UncheckedFigures,
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ],
    });
    const rooms = new Map([
      ["chk-a", 19],
      ["chk-b", 24],
      ["chk-c", 19],
    ]);
    setClaimInline(editor.view, true);
    setClaimRooms(editor.view, rooms);
    setClaimEveryResult(editor.view, true);
    try {
      assertMatchesFresh(editor, true, rooms, true, "initial");
      expect(pluginDecos(editor.state, "claimChecks$").length).toBeGreaterThanOrEqual(4);
      expect(pluginDecos(editor.state, "uncheckedFigures$").length).toBe(2);

      // Type "X" in paragraph b.
      const bStart = editor.state.doc.child(0).nodeSize + 1;
      editor.commands.insertContentAt(bStart, "X");
      assertMatchesFresh(editor, true, rooms, true, "after local type");

      // Undo via Y.UndoManager (whole-doc Yjs replace).
      expect(editor.commands.undo()).toBe(true);
      assertMatchesFresh(editor, true, rooms, true, "after Undo");
      expect(pluginDecos(editor.state, "claimChecks$").length).toBeGreaterThanOrEqual(4);
      expect(pluginDecos(editor.state, "uncheckedFigures$").length).toBe(2);

      // Redo via Y.UndoManager.
      expect(editor.commands.redo()).toBe(true);
      assertMatchesFresh(editor, true, rooms, true, "after Redo");

      // Remote insert in paragraph b from another Y.Doc peer.
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const peerBlocks = peer.getXmlFragment(MIND_CONTENT_FIELD);
      const peerB = peerBlocks.get(1);
      if (peerB instanceof Y.XmlElement) {
        const ytext = peerB.get(0);
        if (ytext instanceof Y.XmlText) ytext.insert(0, "Remote ");
      }
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
      peer.destroy();
      assertMatchesFresh(editor, true, rooms, true, "after remote insert");

      // Remote check landing on paragraph b.
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      doc.transact(() => {
        const pB = blocks.get(1);
        if (pB instanceof Y.XmlElement) {
          const ytext = pB.get(0);
          if (ytext instanceof Y.XmlText) {
            ytext.format(0, ytext.length, {
              "claimCheck--bbbbbbbb": makeCheck("chk-b", ytext.toString(), "supported", true),
            });
          }
        }
      });
      assertMatchesFresh(editor, true, rooms, true, "after check landing");
    } finally {
      editor.destroy();
      doc.destroy();
    }
  });

  // protects=across seeded sequences of Yjs transactions (Undo, Redo, remote inserts, check landings, mark removals, paragraph splits and multi-paragraph AI writes), incremental claims and all decorations (washes, folded inline room padding and unchecked figures) stay equal to a full rebuild (#3943); fails_when=any Yjs sequence diverges from a fresh rebuild; no_claim=DOM painting.
  test("seeded Yjs equivalence holds over Undo, Redo, remote writes, checks, splits and AI paragraphs", () => {
    stubEditorDom();
    const SEEDS = 15;
    const STEPS = 28;
    const UNSURE_WORDS = ["61,200", "7,450", "8,910"];
    const CHECK_STATES: ClaimCheckAttributes["state"][] = [
      "unsupported",
      "contradicted",
      "supported",
    ];

    for (let seedNum = 1; seedNum <= SEEDS; seedNum++) {
      const rand = makeRng(seedNum * 7919 + 17);
      const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)] as T;
      const doc = new Y.Doc();
      const rooms = new Map<string, number>();
      let inline = seedNum % 2 === 0;
      let everyResult = seedNum % 3 === 0;
      let nextCheckId = 1;

      const initial: JSONContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p0" },
            content: [
              {
                type: "text",
                text: "Opening figure 61,200 in paragraph zero.",
                marks: [
                  {
                    type: CLAIM_CHECK_MARK,
                    attrs: makeCheck(
                      "c0",
                      "Opening figure 61,200 in paragraph zero.",
                      "unsupported",
                    ),
                  },
                ],
              },
              { type: CITATION_NODE, attrs: unsureCitation("61,200") },
            ],
          },
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "Middle working paragraph." }],
          },
          {
            type: "paragraph",
            attrs: { id: "p2" },
            content: [
              {
                type: "text",
                text: "Closing contradicted claim for 7,450.",
                marks: [
                  {
                    type: CLAIM_CHECK_MARK,
                    attrs: makeCheck("c2", "Closing contradicted claim for 7,450.", "contradicted"),
                  },
                ],
              },
              { type: CITATION_NODE, attrs: unsureCitation("7,450") },
            ],
          },
        ],
      };
      rooms.set("c0", 19);
      rooms.set("c2", 22);

      const seedEditor = new Editor({
        element: null,
        extensions: [...noteExtensions(), ClaimChecks, UncheckedFigures],
      });
      prosemirrorToYXmlFragment(
        seedEditor.schema.nodeFromJSON(initial),
        doc.getXmlFragment(MIND_CONTENT_FIELD),
      );
      seedEditor.destroy();

      const editor = new Editor({
        element: document.createElement("div"),
        extensions: [
          ...noteExtensions(),
          ClaimChecks,
          UncheckedFigures,
          Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
        ],
      });
      if (inline) setClaimInline(editor.view, true);
      setClaimRooms(editor.view, new Map(rooms));
      if (everyResult) setClaimEveryResult(editor.view, true);

      try {
        const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
        const paragraphAt = (idx: number): Y.XmlElement | null => {
          const item = blocks.get(idx);
          return item instanceof Y.XmlElement && item.nodeName === "paragraph" ? item : null;
        };
        const firstTextOf = (el: Y.XmlElement): Y.XmlText | null => {
          for (const child of el.toArray()) {
            if (child instanceof Y.XmlText) return child;
          }
          return null;
        };

        for (let step = 0; step < STEPS; step++) {
          const op = Math.floor(rand() * 8);
          const count = blocks.length;
          const targetIdx = count > 0 ? Math.floor(rand() * count) : 0;

          if (op === 0 && editor.state.doc.childCount > 0) {
            // Local edit inside a paragraph (captured by Y.UndoManager).
            let offset = 0;
            const childIdx = Math.floor(rand() * editor.state.doc.childCount);
            for (let i = 0; i < childIdx; i++) offset += editor.state.doc.child(i).nodeSize;
            const node = editor.state.doc.child(childIdx);
            if (node.isTextblock) {
              const word = rand() < 0.3 ? ` ${pick(UNSURE_WORDS)} ` : " note ";
              const pos = offset + 1 + Math.min(node.content.size, Math.floor(rand() * 6));
              editor.commands.insertContentAt(pos, word);
            }
          } else if (op === 1) {
            editor.commands.undo();
          } else if (op === 2) {
            editor.commands.redo();
          } else if (op === 3 && count > 0) {
            // Remote insert via peer Y.Doc.
            const peer = new Y.Doc();
            Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
            const p = peer.getXmlFragment(MIND_CONTENT_FIELD).get(targetIdx);
            if (p instanceof Y.XmlElement) {
              const ytext = firstTextOf(p);
              if (ytext) ytext.insert(Math.min(ytext.length, 3), "remote ");
            }
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)));
            peer.destroy();
          } else if (op === 4 && count > 0) {
            // Remote check landing (Yjs format update).
            const p = paragraphAt(targetIdx);
            const ytext = p ? firstTextOf(p) : null;
            if (ytext && ytext.length > 2) {
              const id = `chk-${seedNum}-${nextCheckId++}`;
              const hex = nextCheckId.toString(16).padStart(8, "0");
              const state = pick(CHECK_STATES);
              const worked = state === "supported" && rand() < 0.5;
              const updateRooms = rand() < 0.5;
              if (updateRooms) rooms.set(id, 19 + (nextCheckId % 8));
              doc.transact(() => {
                ytext.format(0, ytext.length, {
                  [`${CLAIM_CHECK_MARK}--${hex}`]: makeCheck(id, ytext.toString(), state, worked),
                });
              });
              if (updateRooms) setClaimRooms(editor.view, new Map(rooms));
            }
          } else if (op === 5 && count > 0) {
            // Remove existing check mark(s) in a paragraph via Yjs format null.
            const p = paragraphAt(targetIdx);
            const ytext = p ? firstTextOf(p) : null;
            if (ytext && ytext.length > 0) {
              const keys = new Set<string>();
              for (const delta of ytext.toDelta() as { attributes?: Record<string, unknown> }[]) {
                for (const key of Object.keys(delta.attributes ?? {})) {
                  if (key === CLAIM_CHECK_MARK || key.startsWith(`${CLAIM_CHECK_MARK}--`)) {
                    keys.add(key);
                  }
                }
              }
              if (keys.size > 0) {
                const clear: Record<string, null> = {};
                for (const key of keys) clear[key] = null;
                doc.transact(() => {
                  ytext.format(0, ytext.length, clear);
                });
              }
            }
          } else if (
            op === 6 &&
            editor.state.doc.childCount > 0 &&
            editor.state.doc.childCount < 14
          ) {
            // Split a paragraph at an interior offset.
            let offset = 0;
            const childIdx = Math.floor(rand() * editor.state.doc.childCount);
            for (let i = 0; i < childIdx; i++) offset += editor.state.doc.child(i).nodeSize;
            const node = editor.state.doc.child(childIdx);
            if (node.isTextblock && node.content.size > 4) {
              const splitPos = offset + 1 + Math.floor(node.content.size / 2);
              editor.chain().setTextSelection(splitPos).splitBlock().run();
            }
          } else if (op === 7 && count < 14) {
            // AI write of multiple paragraphs (with an unsure scan citation and a check mark).
            doc.transact(() => {
              const word = pick(UNSURE_WORDS);
              const sentence = `AI paragraph saw ${word}.`;
              const pA = new Y.XmlElement("paragraph");
              const tA = new Y.XmlText(sentence);
              const id = `ai-${seedNum}-${nextCheckId++}`;
              const hex = nextCheckId.toString(16).padStart(8, "0");
              const cite = new Y.XmlElement(CITATION_NODE);
              for (const [k, v] of Object.entries(unsureCitation(word))) {
                (cite as unknown as { setAttribute: (a: string, b: unknown) => void }).setAttribute(
                  k,
                  v,
                );
              }
              pA.insert(0, [tA, cite]);
              const pB = new Y.XmlElement("paragraph");
              pB.insert(0, [new Y.XmlText("Second AI follow-up sentence.")]);
              blocks.insert(Math.min(targetIdx, blocks.length), [pA, pB]);
              tA.format(0, sentence.length, {
                [`${CLAIM_CHECK_MARK}--${hex}`]: makeCheck(id, sentence, "unsupported"),
              });
            });
          }

          if (step === 10) {
            inline = !inline;
            setClaimInline(editor.view, inline);
          }
          if (step === 18) {
            everyResult = !everyResult;
            setClaimEveryResult(editor.view, everyResult);
          }

          assertMatchesFresh(
            editor,
            inline,
            rooms,
            everyResult,
            `seed=${seedNum} step=${step} op=${op}`,
          );
        }
      } finally {
        editor.destroy();
        doc.destroy();
      }
    }
  });

  // protects=a check landing NOT followed by setClaimRooms, edits and remote checks inside a table, and heading-to-paragraph retypes keep incremental claims and decorations identical to a fresh rebuild (#3943); fails_when=a landing check relies on a trailing setClaimRooms rebuild, table cell changes drop sibling decorations, or retyping a heading diverges from a fresh build; no_claim=DOM painting.
  test("table edits, check landing without setClaimRooms, and heading-to-paragraph retype stay equal to a fresh rebuild", () => {
    stubEditorDom();
    const doc = new Y.Doc();
    const hText = "Revenue summary for 2025.";
    const cellAText = "North basin volume hit 61,200 TEU.";
    const cellBText = "South basin remained steady at 18,400 TEU.";
    const tailText = "Closing unsupported sentence.";
    const initial: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2, id: "h1" },
          content: [{ type: "text", text: hText }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Region" }] }],
                },
                {
                  type: "tableHeader",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Detail" }] }],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "cell-a" },
                      content: [
                        {
                          type: "text",
                          text: cellAText,
                          marks: [
                            {
                              type: CLAIM_CHECK_MARK,
                              attrs: makeCheck("chk-cell-a", cellAText, "contradicted"),
                            },
                          ],
                        },
                        { type: CITATION_NODE, attrs: unsureCitation("61,200") },
                      ],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "cell-b" },
                      content: [{ type: "text", text: cellBText }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: "tail" },
          content: [
            {
              type: "text",
              text: tailText,
              marks: [
                {
                  type: CLAIM_CHECK_MARK,
                  attrs: makeCheck("chk-tail", tailText, "unsupported"),
                },
              ],
            },
          ],
        },
      ],
    };
    const seed = new Editor({
      element: null,
      extensions: [...noteExtensions(), ClaimChecks, UncheckedFigures],
    });
    prosemirrorToYXmlFragment(
      seed.schema.nodeFromJSON(initial),
      doc.getXmlFragment(MIND_CONTENT_FIELD),
    );
    seed.destroy();

    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [
        ...noteExtensions(),
        ClaimChecks,
        UncheckedFigures,
        Collaboration.configure({ document: doc, field: MIND_CONTENT_FIELD }),
      ],
    });
    const rooms = new Map([
      ["chk-cell-a", 19],
      ["chk-tail", 21],
    ]);
    setClaimInline(editor.view, true);
    setClaimRooms(editor.view, rooms);
    setClaimEveryResult(editor.view, true);

    try {
      assertMatchesFresh(editor, true, rooms, true, "table+heading initial");

      // 1. Land a check on cell-b WITHOUT calling setClaimRooms afterwards.
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const tableEl = blocks.get(1);
      expect(tableEl instanceof Y.XmlElement && tableEl.nodeName === "table").toBe(true);
      if (tableEl instanceof Y.XmlElement) {
        const dataRow = tableEl.get(1);
        const cellB = dataRow instanceof Y.XmlElement ? dataRow.get(1) : null;
        const cellBParagraph = cellB instanceof Y.XmlElement ? cellB.get(0) : null;
        const cellBTextNode = cellBParagraph instanceof Y.XmlElement ? cellBParagraph.get(0) : null;
        expect(cellBTextNode instanceof Y.XmlText).toBe(true);
        if (cellBTextNode instanceof Y.XmlText) {
          doc.transact(() => {
            cellBTextNode.format(0, cellBTextNode.length, {
              "claimCheck--cc000001": makeCheck(
                "chk-cell-b",
                cellBTextNode.toString(),
                "unsupported",
              ),
            });
          });
        }
      }
      assertMatchesFresh(editor, true, rooms, true, "table check landing without setClaimRooms");

      // 2. Local edit inside cell-b, then Undo and Redo.
      let cellBPos = -1;
      editor.state.doc.descendants((node, pos) => {
        if (node.isTextblock && node.textContent.includes("South basin")) {
          cellBPos = pos + 1;
          return false;
        }
        return true;
      });
      expect(cellBPos).toBeGreaterThan(0);
      editor.commands.insertContentAt(cellBPos, "Updated ");
      assertMatchesFresh(editor, true, rooms, true, "after local table cell edit");
      expect(editor.commands.undo()).toBe(true);
      assertMatchesFresh(editor, true, rooms, true, "after table cell Undo");
      expect(editor.commands.redo()).toBe(true);
      assertMatchesFresh(editor, true, rooms, true, "after table cell Redo");

      // 3. Retype the opening heading to a paragraph, land a check without setClaimRooms, then retype back to heading.
      expect(editor.chain().setTextSelection(2).setParagraph().run()).toBe(true);
      expect(editor.state.doc.child(0).type.name).toBe("paragraph");
      assertMatchesFresh(editor, true, rooms, true, "after heading-to-paragraph retype");

      const firstBlock = blocks.get(0);
      const firstText = firstBlock instanceof Y.XmlElement ? firstBlock.get(0) : null;
      expect(firstText instanceof Y.XmlText).toBe(true);
      if (firstText instanceof Y.XmlText) {
        doc.transact(() => {
          firstText.format(0, firstText.length, {
            "claimCheck--cc000002": makeCheck(
              "chk-retyped",
              firstText.toString(),
              "supported",
              true,
            ),
          });
        });
      }
      assertMatchesFresh(
        editor,
        true,
        rooms,
        true,
        "after check landing on retyped paragraph without setClaimRooms",
      );

      expect(editor.chain().setTextSelection(2).setHeading({ level: 2 }).run()).toBe(true);
      expect(editor.state.doc.child(0).type.name).toBe("heading");
      assertMatchesFresh(editor, true, rooms, true, "after paragraph-to-heading retype");
      expect(editor.commands.undo()).toBe(true);
      assertMatchesFresh(editor, true, rooms, true, "after retype Undo");
    } finally {
      editor.destroy();
      doc.destroy();
    }
  });
});
