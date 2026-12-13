import { getSchema, type JSONContent } from "@tiptap/core";
import type { NodeType } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { describe, expect, test } from "vitest";
import { CITATION_NODE, PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import {
  type CitationGroup,
  CitationNumbers,
  citationNumbersPlugin,
  groupKeyStep,
  numberCitations,
  numberedCitations,
  numberFootnotes,
  textBlockEdited,
} from "../../src/renderer/src/editor/citationNumbers";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const schema = getSchema(noteExtensions());

const citation = (documentId: string): JSONContent => ({
  type: CITATION_NODE,
  attrs: { documentId, documentName: documentId, check: "found" },
});

/** A Citation of a Document's page, as the editor stores it after a check found its quote. */
const placed = (documentId: string, page: number, check = "found"): JSONContent => ({
  type: CITATION_NODE,
  attrs: {
    documentId,
    documentName: documentId,
    contentHash: `${documentId}-v1`,
    pageFrom: page,
    pageTo: page,
    quote: "A quote from the page.",
    check,
    checkReason: null,
  },
});

const paragraph = (id: string, ...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content,
});

const text = (value: string): JSONContent => ({ type: "text", text: value });

/** An editor's state holding these Blocks, with the Citation numbers. */
const stateWith = (blocks: JSONContent[]) =>
  EditorState.create({
    doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
    plugins: [citationNumbersPlugin()],
  });

/** Each Citation's key and the Document it cites. */
const listed = (state: EditorState) =>
  numberedCitations(state).map((each) => `${each.key} ${each.attributes.documentId}`);

describe("Citation numbers", () => {
  test("number the Citations within each Block, top to bottom", () => {
    const state = stateWith([
      paragraph("a", text("Tides "), citation("tides"), text(" and "), citation("moon")),
      paragraph("b", text("Notes")),
      paragraph("c", citation("harbour")),
    ]);

    expect(listed(state)).toEqual(["a:1 tides", "a:2 moon", "c:1 harbour"]);
    expect(numberedCitations(state)).toEqual(numberCitations(state.doc));
  });

  test("follow the document as it changes, worked out once per change for every reader", () => {
    let state = stateWith([
      paragraph("a", text("Tides "), citation("tides")),
      paragraph("b", text("Notes")),
      paragraph("c", citation("harbour")),
    ]);
    const before = numberedCitations(state);

    // A selection isn't a change: the same list.
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    expect(numberedCitations(state)).toBe(before);

    // Typing before a Citation moves it.
    state = state.apply(state.tr.insertText("Spring ", 1));
    const after = numberedCitations(state);
    expect(after.map((each) => each.pos)).toEqual(before.map((each) => each.pos + 7));
    expect(after).toEqual(numberCitations(state.doc));

    // A Citation added before another renumbers it.
    state = state.apply(state.tr.insert(1, schema.nodeFromJSON(citation("moon"))));
    expect(listed(state)).toEqual(["a:1 moon", "a:2 tides", "c:1 harbour"]);
  });

  test("move along as text is typed, in a Note or beside them, without being worked out again", () => {
    let state = stateWith([
      paragraph("a", text("Tides "), citation("tides")),
      paragraph("b", text("Notes")),
      paragraph("c", citation("harbour"), text(" and "), citation("moon")),
    ]);
    const plugin = state.plugins[0];
    const decorated = (current: EditorState) =>
      (plugin?.getState(current) as { decorations: DecorationSet } | undefined)?.decorations
        .find()
        .map((each) => [each.from, each.spec.citationNumber]) ?? [];
    const notes = 1 + (state.doc.firstChild?.nodeSize ?? 0);
    for (const key of "Spring and neap") {
      state = state.apply(state.tr.insertText(key, notes + 1));
    }
    state = state.apply(state.tr.delete(notes + 1, notes + 3));
    // Between the last two Citations, and before the first.
    const harbour = numberedCitations(state)[1]?.pos ?? 0;
    state = state.apply(state.tr.insertText(" tides", harbour + 1));
    state = state.apply(state.tr.insertText("The ", 1));

    expect(listed(state)).toEqual(["a:1 tides", "c:1 harbour", "c:2 moon"]);
    expect(numberedCitations(state)).toEqual(numberCitations(state.doc));
    expect(decorated(state)).toEqual(
      numberCitations(state.doc).map((each) => [each.pos, each.number]),
    );
  });

  test("a Numbered Citation of a source and place already cited repeats that footnote's number", () => {
    // The Word export has one footnote for each source and place (#1381), so the marks the
    // reader matches to it say the same number (#2292).
    const state = stateWith([
      paragraph("a", placed("tides", 1), text(" and "), placed("tides", 1), text(".")),
      paragraph("b", placed("tides", 2)),
      paragraph("c", placed("tides", 1), placed("moon", 1)),
    ]);
    expect(
      numberedCitations(state).map((each) => `${each.number}${each.footnote ? "" : " reused"}`),
    ).toEqual(["1", "1 reused", "2", "1 reused", "3"]);
  });

  test("a source and place whose check differs, or another version, is a footnote of its own", () => {
    const state = stateWith([
      paragraph("a", placed("tides", 1), placed("tides", 1, "not-found"), text(" and "), {
        ...placed("tides", 1),
        attrs: { ...placed("tides", 1).attrs, contentHash: "tides-v2" },
      }),
    ]);
    expect(numberedCitations(state).map((each) => each.number)).toEqual([1, 2, 3]);
    expect(numberedCitations(state).every((each) => each.footnote)).toBe(true);
  });

  test("a footnote the User wrote keeps the number the export gives the next source and place", () => {
    const own: JSONContent = {
      type: "footnote",
      attrs: { id: "own-1" },
      content: [{ type: "text", text: "Mine." }],
    };
    const state = stateWith([
      paragraph("a", placed("tides", 1), own, placed("tides", 1)),
      paragraph("b", placed("moon", 1)),
    ]);
    // One footnote for the repeated source and place, the User's second, the new one third.
    expect(numberedCitations(state).map((each) => each.number)).toEqual([1, 1, 3]);
  });

  test("a Citation a change still waiting adds or removes is a footnote of its own, so later numbers stay", () => {
    const pending = {
      ...placed("tides", 1),
      attrs: {
        ...placed("tides", 1).attrs,
        [PROPOSAL_ATTRIBUTE]: { id: "p1", request: "r", kind: "insert" },
      },
    };
    const state = stateWith([
      paragraph("a", pending),
      paragraph("b", placed("tides", 1), placed("moon", 1)),
    ]);
    // The change's mark takes one note, the live mark of the same place another, so Moon is 3
    // in the file and on screen.
    expect(numberedCitations(state).map((each) => each.number)).toEqual([1, 2, 3]);
  });

  test("two web pages with the same text, cited at one place, show two numbers; two copies of one file show one", () => {
    const page = (id: string): JSONContent => ({
      ...placed(id, 1),
      attrs: { ...placed(id, 1).attrs, contentHash: "same-text" },
    });
    const web = (address: string) => ({
      address,
      origin: "user" as const,
      siteName: "Tide Wiki",
      author: null,
      published: null,
      fetchedAt: "2026-10-01T00:00:00Z",
      versions: [],
      picturesLeftOut: 0,
      look: null,
    });
    const shownWith = (addresses: [string, string] | null) => {
      const documents = ["page-a", "page-b"].map((id, index) => ({
        id,
        contentHash: "same-text",
        web: addresses ? web(addresses[index] ?? "") : null,
      }));
      const state = EditorState.create({
        doc: schema.nodeFromJSON({
          type: "doc",
          content: [
            paragraph("a", page("page-a"), page("page-b"), text(" and again "), page("page-b")),
          ],
        }),
        plugins: [citationNumbersPlugin(undefined, () => ({ documents }))],
      });
      return numberedCitations(state);
    };
    // Side by side, the two pages are two chips with two numbers; the second cited again repeats its own.
    const pages = shownWith(["https://tides.example/a", "https://tides.example/b"]);
    expect(pages.map((each) => each.number)).toEqual([1, 2, 2]);
    expect(pages[0]?.shownBy).not.toBe(pages[1]?.shownBy);
    // Two copies of one file are one source: one number, and side by side one chip.
    const copies = shownWith(null);
    expect(copies.map((each) => each.number)).toEqual([1, 1, 1]);
    expect(copies[0]?.shownBy).toBe(copies[1]?.shownBy);
  });

  test("a Document removed since turns a found and a not-found mark of one place into one footnote", () => {
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [paragraph("a", placed("tides", 1), placed("tides", 1, "not-found"))],
    });
    // Live, the two checks differ, so they are two footnotes; with the Document gone neither can
    // be checked, and they are the one unverified footnote the file writes.
    expect(
      numberFootnotes(doc, "numbered", {
        documents: [{ id: "tides", contentHash: "tides-v1" }],
      }).citations.map((each) => each.number),
    ).toEqual([1, 2]);
    expect(
      numberFootnotes(doc, "numbered", { documents: [] }).citations.map((each) => each.number),
    ).toEqual([1, 1]);
  });
});

describe("Citations side by side with one number (#3654)", () => {
  /** Each Citation's number, and the place of the Citation whose chip shows it. */
  const shown = (state: EditorState) =>
    numberedCitations(state).map((each) => `${each.number}@${each.shownBy}`);

  test("show as one chip, drawn by the first of them; apart, each shows its own", () => {
    const state = stateWith([
      paragraph(
        "a",
        text("Slow"),
        placed("tides", 1),
        placed("tides", 2),
        placed("tides", 2),
        placed("tides", 2),
        text("."),
      ),
      paragraph("b", text("Fast"), placed("tides", 2), text(" and slow"), placed("tides", 2)),
    ]);
    expect(shown(state)).toEqual(["1@0", "2@1", "2@1", "2@1", "2@4", "2@5"]);
  });

  test("join each number once across a run, spaces between included, at its first place", () => {
    const state = stateWith([
      paragraph(
        "a",
        text("Run"),
        placed("tides", 2),
        text(" "),
        placed("tides", 3),
        placed("tides", 2),
      ),
    ]);
    expect(shown(state)).toEqual(["1@0", "2@1", "1@0"]);
  });

  test("never join a screen's Citations: each card shows the screen it quotes", () => {
    const screen = (from: number): JSONContent => ({
      type: CITATION_NODE,
      attrs: {
        documentId: "meeting",
        documentName: "Meeting",
        contentHash: "meeting-v1",
        quote: "Words on the shared screen.",
        location: {
          kind: "screen",
          at: "2026-10-14T13:05:00.000Z",
          screen: "m/1",
          from,
          to: from + 8,
        },
        check: "found",
        checkReason: null,
      },
    });
    const state = stateWith([paragraph("a", text("Shown"), screen(0), screen(0))]);
    expect(shown(state)).toEqual(["1@0", "1@1"]);
  });

  test("never join a quote found with one not found: they carry two numbers", () => {
    const state = stateWith([
      paragraph("a", text("Mixed"), placed("tides", 2), placed("tides", 2, "not-found")),
    ]);
    expect(shown(state)).toEqual(["1@0", "2@1"]);
  });

  test("tell the first one's node view its group, and the others that they show nothing", () => {
    const state = stateWith([
      paragraph("a", text("Slow"), placed("tides", 2), placed("tides", 2), placed("moon", 1)),
    ]);
    const plugin = state.plugins[0];
    const groups = (
      plugin?.getState(state) as { decorations: DecorationSet } | undefined
    )?.decorations
      .find()
      .map((each) => each.spec.citationGroup as CitationGroup | undefined)
      .filter((each) => each !== undefined);
    expect(groups).toEqual([
      { key: "a:1", shows: true, members: ["a:1", "a:2"] },
      { key: "a:2", shows: false, members: [] },
      { key: "a:3", shows: true, members: ["a:3"] },
    ]);
  });

  test("keep each group a change leaves as it was, so its Citation isn't drawn again (#3943)", () => {
    let state = stateWith([
      paragraph("a", text("Slow"), placed("tides", 2), placed("tides", 2), placed("moon", 1)),
      paragraph("b", placed("harbour", 1), text(" and "), placed("moon", 3)),
    ]);
    const groupsOf = (now: EditorState) =>
      new Map(
        (
          (
            now.plugins[0]?.getState(now) as { decorations: DecorationSet } | undefined
          )?.decorations.find() ?? []
        ).flatMap((each) => {
          const group = each.spec.citationGroup as CitationGroup | undefined;
          return group ? [[group.key, group] as const] : [];
        }),
      );
    const before = groupsOf(state);

    // Typed beside them in a Block of several Citations, which numbers the Note again.
    state = state.apply(state.tr.insertText("ly", 5));
    const typed = groupsOf(state);
    expect([...typed.keys()]).toEqual(["a:1", "a:2", "a:3", "b:1", "b:2"]);
    for (const [key, group] of typed) expect(group, key).toBe(before.get(key));

    // Typed between the two Citations of one chip: they part, and only they are drawn again.
    state = state.apply(state.tr.insertText("x", 8));
    const parted = groupsOf(state);
    expect(parted.get("a:1")).toEqual({ key: "a:1", shows: true, members: ["a:1"] });
    expect(parted.get("a:2")).toEqual({ key: "a:2", shows: true, members: ["a:2"] });
    for (const key of ["a:3", "b:1", "b:2"]) expect(parted.get(key), key).toBe(before.get(key));
  });

  test("are crossed by the caret in one step, and removed by one Backspace or Delete", () => {
    const state = stateWith([
      paragraph(
        "a",
        text("Slow"),
        placed("tides", 2),
        placed("tides", 2),
        placed("tides", 2),
        text("."),
      ),
    ]);
    const first = numberedCitations(state)[0]?.pos ?? 0;
    const after = first + 3;
    const at = (pos: number) =>
      state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    expect(groupKeyStep(at(first), "ArrowRight")?.selection.from).toBe(after);
    expect(groupKeyStep(at(after), "ArrowLeft")?.selection.from).toBe(first);
    // Inside the chip, where a click may leave the caret: out to its edge.
    expect(groupKeyStep(at(first + 1), "ArrowRight")?.selection.from).toBe(after);
    // Shift with an arrow takes the whole chip into the selection in one press, from either side,
    // and keeps where the selection started.
    const widened = groupKeyStep(at(first), "Shift-ArrowRight")?.selection;
    expect([widened?.anchor, widened?.head]).toEqual([first, after]);
    const back = groupKeyStep(at(after), "Shift-ArrowLeft")?.selection;
    expect([back?.anchor, back?.head]).toEqual([after, first]);
    const fromWord = state.apply(
      state.tr.setSelection(TextSelection.create(state.doc, first - 4, first)),
    );
    const further = groupKeyStep(fromWord, "Shift-ArrowRight")?.selection;
    expect([further?.anchor, further?.head]).toEqual([first - 4, after]);
    const removed = groupKeyStep(at(after), "Backspace");
    expect(removed?.doc.textContent).toBe("Slow.");
    expect(numberCitations(removed?.doc ?? state.doc)).toHaveLength(0);
    expect(groupKeyStep(at(first), "Delete")?.doc.textContent).toBe("Slow.");
    // Past the chip, and beside a chip of one Citation, the keys do what they always do.
    expect(groupKeyStep(at(after + 1), "Backspace")).toBeNull();
    // "9 10 9": the second 9 shows in the first chip; the keys go past it to "10" and leave it be.
    const run = stateWith([
      paragraph(
        "a",
        text("Run"),
        placed("tides", 2),
        placed("tides", 3),
        placed("tides", 2),
        text("."),
      ),
    ]);
    const [nine, ten, again] = numberedCitations(run).map((each) => each.pos);
    const end = (again ?? 0) + 1;
    const inRun = (pos: number) =>
      run.apply(run.tr.setSelection(TextSelection.create(run.doc, pos)));
    expect(groupKeyStep(inRun(end), "ArrowLeft")?.selection.from).toBe(ten);
    const tenGone = groupKeyStep(inRun(end), "Backspace");
    expect(numberCitations(tenGone?.doc ?? run.doc).map((each) => each.number)).toEqual([1, 1]);
    const nineGone = groupKeyStep(inRun((nine ?? 0) + 1), "Backspace");
    expect(numberCitations(nineGone?.doc ?? run.doc).map((each) => each.number)).toEqual([1]);
    // Spaces between them are passed with them, and taken with them.
    const spaced = stateWith([
      paragraph("a", text("Spaced"), placed("tides", 2), text(" "), placed("tides", 2), text(".")),
    ]);
    const [lead, last] = numberedCitations(spaced).map((each) => each.pos);
    const inSpaced = (pos: number) =>
      spaced.apply(spaced.tr.setSelection(TextSelection.create(spaced.doc, pos)));
    expect(groupKeyStep(inSpaced(lead ?? 0), "ArrowRight")?.selection.from).toBe((last ?? 0) + 1);
    expect(groupKeyStep(inSpaced((last ?? 0) + 1), "Backspace")?.doc.textContent).toBe("Spaced .");
    const single = stateWith([paragraph("a", text("One"), placed("tides", 2), text("."))]);
    const one = numberedCitations(single)[0]?.pos ?? 0;
    expect(
      groupKeyStep(
        single.apply(single.tr.setSelection(TextSelection.create(single.doc, one + 1))),
        "Backspace",
      ),
    ).toBeNull();
  });
  test("hidden by their chips (#4155), are passed by Backspace and Delete, which take only what is seen", () => {
    // "A1 A2B1B2": two Citations of one place with a space between, then two of another; every
    // chip hidden, as with numbers hidden. A key beside them acts on the text beyond, never on them.
    const state = stateWith([
      paragraph(
        "a",
        text("Words"),
        placed("tides", 2),
        text(" "),
        placed("tides", 2),
        placed("tides", 3),
        placed("tides", 3),
        text(". More"),
      ),
    ]);
    const all = numberedCitations(state);
    expect(all.map((each, place) => each.shownBy === place)).toEqual([true, false, true, false]);
    const leads = new Set(
      all.filter((each, place) => each.shownBy === place).map((each) => each.pos),
    );
    const hiddenChip = (pos: number) => leads.has(pos);
    const first = all[0]?.pos ?? 0;
    const end = (all.at(-1)?.pos ?? 0) + 1;
    /** The key as the editor runs it: the group step, then the key's own deletion where it moved. */
    const press = (at: number, key: "Backspace" | "Delete") => {
      const start = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
      const step = groupKeyStep(start, key, hiddenChip);
      expect(step?.docChanged ?? false, `${key} at ${at}`).toBe(false);
      const moved = step ? start.apply(step) : start;
      const head = moved.selection.head;
      return (key === "Delete" ? moved.tr.delete(head, head + 1) : moved.tr.delete(head - 1, head))
        .doc;
    };
    const cases: [number, "Backspace" | "Delete", string][] = [
      [first, "Delete", "Words  More"],
      [first, "Backspace", "Word . More"],
      [end, "Backspace", "Word . More"],
      [end, "Delete", "Words  More"],
      [first + 1, "Delete", "Words  More"],
      [first + 2, "Backspace", "Word . More"],
    ];
    for (const [at, key, left] of cases) {
      const doc = press(at, key);
      expect(numberCitations(doc), `${key} at ${at}`).toHaveLength(4);
      expect(doc.textContent.replace(/\s+/g, " "), `${key} at ${at}`).toBe(
        left.replace(/\s+/g, " "),
      );
    }
    // A chip that shows is removed whole by the key beside it, as before.
    const shown = state.apply(state.tr.setSelection(TextSelection.create(state.doc, end)));
    expect(numberCitations(groupKeyStep(shown, "Backspace")?.doc ?? state.doc)).toHaveLength(2);
  });
});

describe("A change that only edits inside one text block", () => {
  const blocks = [
    paragraph("a", text("Tides "), citation("tides"), text(" and "), citation("moon")),
    paragraph("b", text("Notes")),
    paragraph("c", text("More")),
  ];
  const start = EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content: blocks }) });
  /** Where the text of the Block at this index starts. */
  const textOf = (index: number) => {
    let at = 0;
    start.doc.forEach((_node, offset, i) => {
      if (i === index) at = offset + 1;
    });
    return at;
  };

  test("is typing, deleting or formatting in one text block, beside its Citations too", () => {
    const notes = textOf(1);
    expect(textBlockEdited(start.tr.insertText("x", notes + 2))).toBe(notes - 1);
    expect(textBlockEdited(start.tr.insertText("x", notes))).toBe(notes - 1);
    expect(textBlockEdited(start.tr.delete(notes, notes + 2))).toBe(notes - 1);
    expect(textBlockEdited(start.tr.addMark(notes, notes + 3, schema.mark("bold")))).toBe(
      notes - 1,
    );
    // Before, after and between Citations: they stay the same Citations.
    const tides = textOf(0);
    expect(textBlockEdited(start.tr.insertText("x", tides + 6))).toBe(tides - 1);
    expect(textBlockEdited(start.tr.insertText("x", tides + 7))).toBe(tides - 1);
    expect(textBlockEdited(start.tr.delete(tides + 8, tides + 10))).toBe(tides - 1);
  });

  test("isn't one that adds, removes or replaces a Citation, spans blocks, or changes none", () => {
    const notes = textOf(1);
    const tides = textOf(0);
    // A Citation pasted in, deleted, or replaced by another.
    const moon = schema.nodeFromJSON(citation("moon"));
    expect(textBlockEdited(start.tr.insert(notes + 1, moon))).toBeNull();
    expect(textBlockEdited(start.tr.delete(tides + 6, tides + 7))).toBeNull();
    expect(textBlockEdited(start.tr.replaceWith(tides + 6, tides + 7, moon))).toBeNull();
    // Enter splits the block; Backspace at its start joins two.
    expect(textBlockEdited(start.tr.split(notes + 2))).toBeNull();
    expect(textBlockEdited(start.tr.join(notes - 1))).toBeNull();
    expect(textBlockEdited(start.tr.delete(notes + 2, textOf(2) + 1))).toBeNull();
    // A Note turned into a heading.
    expect(
      textBlockEdited(
        start.tr.setBlockType(notes, notes, schema.nodes.heading as NodeType, { level: 2 }),
      ),
    ).toBeNull();
    // Two edits at once, or only a new selection.
    expect(
      textBlockEdited(start.tr.insertText("x", notes + 1).insertText("y", textOf(2) + 2)),
    ).toBeNull();
    expect(
      textBlockEdited(start.tr.setSelection(TextSelection.create(start.doc, notes))),
    ).toBeNull();
  });
});

describe("Side-by-side Citation spacing and hidden joined chips", () => {
  test("marks spaces between side-by-side Citations with citation-gap-space and following chips with node-citation--side-by-side", () => {
    const plugins = CitationNumbers.configure({}).config.addProseMirrorPlugins?.call({
      name: "citationNumbers",
      options: { form: () => "numbered", live: () => ({ documents: null }) },
      storage: {},
      editor: {} as never,
      type: null,
      parent: undefined,
    });
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        paragraph(
          "a",
          text("Tides "),
          placed("tides", 1),
          text("   "),
          {
            type: CITATION_NODE,
            attrs: {
              documentId: "tides",
              documentName: "tides",
              contentHash: "tides-v1",
              pageFrom: 1,
              pageTo: 1,
              quote: "Second quote on the same page.",
              check: "found",
              checkReason: null,
            },
          },
          text("  "),
          placed("moon", 2),
          text("."),
        ),
      ],
    });
    const state = EditorState.create({ doc, plugins: plugins ?? [] });
    const numbers = numberFootnotes(doc);
    // Same-page distinct quotes share number 1 and collapse to one visible chip (shownBy = 0).
    expect(
      numbers.citations.map((each) => ({ number: each.number, shownBy: each.shownBy })),
    ).toEqual([
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
      { number: 2, shownBy: 2 },
    ]);

    const nodeDecos =
      (
        state.plugins[0]?.getState(state) as { decorations: DecorationSet } | undefined
      )?.decorations.find() ?? [];
    const sideBySideClasses = nodeDecos.map(
      (deco) => (deco as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class,
    );
    expect(sideBySideClasses).toEqual([
      undefined,
      "node-citation--side-by-side",
      "node-citation--side-by-side",
    ]);

    const spaceDecos =
      (state.plugins[1]?.getState(state) as { set: DecorationSet } | undefined)?.set.find() ?? [];
    const spaceClasses = spaceDecos.map((deco) => ({
      text: doc.textBetween(deco.from, deco.to),
      className: (deco as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class,
    }));
    expect(spaceClasses).toEqual([
      { text: " ", className: "citation-lead-space" },
      { text: "   ", className: "citation-gap-space" },
      { text: "  ", className: "citation-gap-space" },
    ]);
  });

  test("collapses all intervening spaces between 5 hidden joined same-source Citations directly before a full stop", () => {
    const plugins = CitationNumbers.configure({}).config.addProseMirrorPlugins?.call({
      name: "citationNumbers",
      options: { form: () => "numbered", live: () => ({ documents: null }) },
      storage: {},
      editor: {} as never,
      type: null,
      parent: undefined,
    });
    const samePage = (quote: string): JSONContent => ({
      type: CITATION_NODE,
      attrs: {
        documentId: "tides",
        documentName: "tides",
        contentHash: "tides-v1",
        pageFrom: 1,
        pageTo: 1,
        quote,
        check: "found",
        checkReason: null,
      },
    });
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        paragraph(
          "a",
          text("Demurrage charges "),
          samePage("Quote one."),
          text(" "),
          samePage("Quote two."),
          text(" "),
          samePage("Quote three."),
          text(" "),
          samePage("Quote four."),
          text(" "),
          samePage("Quote five."),
          text("."),
        ),
      ],
    });
    const state = EditorState.create({ doc, plugins: plugins ?? [] });
    const numbers = numberFootnotes(doc);
    // All 5 share number 1 and join into the first visible chip (shownBy = 0), so chips 2..5 render
    // as hidden `.citation-marker--joined` markers.
    expect(
      numbers.citations.map((each) => ({ number: each.number, shownBy: each.shownBy })),
    ).toEqual([
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
    ]);

    const nodeDecos =
      (
        state.plugins[0]?.getState(state) as { decorations: DecorationSet } | undefined
      )?.decorations.find() ?? [];
    const attrs = nodeDecos.map(
      (deco) =>
        (deco as unknown as { type?: { attrs?: Record<string, string> } }).type?.attrs ?? {},
    );
    expect(attrs[0]?.["data-citation-group"]).toBe("a:1 a:2 a:3 a:4 a:5");
    expect(attrs.slice(1).every((each) => each["data-citation-group"] === "")).toBe(true);
    expect(attrs.slice(1).every((each) => each.class === "node-citation--side-by-side")).toBe(true);

    const spaceDecos =
      (state.plugins[1]?.getState(state) as { set: DecorationSet } | undefined)?.set.find() ?? [];
    const spaceClasses = spaceDecos.map((deco) => ({
      text: doc.textBetween(deco.from, deco.to),
      className: (deco as unknown as { type?: { attrs?: { class?: string } } }).type?.attrs?.class,
    }));
    expect(spaceClasses).toEqual([
      { text: " ", className: "citation-lead-space" },
      { text: " ", className: "citation-gap-space" },
      { text: " ", className: "citation-gap-space" },
      { text: " ", className: "citation-gap-space" },
      { text: " ", className: "citation-gap-space" },
    ]);
  });

  test("renumbers and regroups immediately when Backspace joins two paragraphs", () => {
    let state = stateWith([
      paragraph("a", text("First"), placed("tides", 2)),
      paragraph("b", placed("tides", 2), text(" second")),
    ]);
    expect(
      numberedCitations(state).map((each) => ({ number: each.number, shownBy: each.shownBy })),
    ).toEqual([
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 1 },
    ]);

    const boundary = state.doc.child(0).nodeSize;
    state = state.apply(state.tr.join(boundary));

    expect(
      numberedCitations(state).map((each) => ({ number: each.number, shownBy: each.shownBy })),
    ).toEqual([
      { number: 1, shownBy: 0 },
      { number: 1, shownBy: 0 },
    ]);
    const groups = (
      state.plugins[0]?.getState(state) as { decorations: DecorationSet } | undefined
    )?.decorations
      .find()
      .map((each) => each.spec.citationGroup as CitationGroup | undefined)
      .filter((each) => each !== undefined);
    expect(groups).toEqual([
      { key: "a:1", shows: true, members: ["a:1", "a:2"] },
      { key: "a:2", shows: false, members: [] },
    ]);
  });
});
