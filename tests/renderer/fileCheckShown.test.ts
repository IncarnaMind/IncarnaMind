import { act, createElement, type FunctionComponent } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document } from "../../src/core/api";
import type { SlideOutline } from "../../src/core/documents/formats/pptx";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import type { CellMarks } from "../../src/renderer/src/viewer/sheetCells";
import type { SlideCheckRanges } from "../../src/renderer/src/viewer/slides/slidePlaces";
import { mountViewerDom } from "../helpers/viewerDom";

const check = vi.hoisted(() => ({ file: null as unknown }));
vi.mock("../../src/renderer/src/fileCheck", () => ({ useFileCheck: () => check.file }));
vi.mock("../../src/renderer/src/viewer/checkEditor", () => ({
  useDocumentFolder: () => null,
  useCheckEditor: () => ({
    editor: { isDestroyed: true },
    doc: {},
    blocks: [],
    targetId: "check",
    everyResult: false,
  }),
}));
vi.mock("@tiptap/react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  EditorContent: () => null,
}));

type UseSheetCheck = (document: Document, shown: string) => { marks: CellMarks } | null;
type UseDeckCheck = (
  document: Document,
  shown: string,
  outlines: readonly SlideOutline[],
  drawingOf: () => null,
) => { check: { slides: ReadonlyMap<number, SlideCheckRanges> } | null };

const CHECKED = "checked-version";
const document_ = { id: "file", name: "Harbour", kind: "xlsx", contentHash: CHECKED } as Document;
const mark: FileCheckMark = {
  checkId: "berths",
  blockId: "line",
  text: "The last berth is wrong.",
  state: "look",
  page: 1,
  heading: "claim.why.unsupported",
  quiet: false,
  wash: "unsupported",
};

describe("a file's check on what the viewer shows (#4972)", () => {
  let dom: ReturnType<typeof mountViewerDom>;
  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
    check.file = {
      checkDoc: { targetId: "check" },
      marks: [mark],
      cellNames: {},
      verification: { workbook: { cells: { line: "Berths!B4" }, differs: [] } },
    } as unknown as FileCheckView;
  });
  afterEach(async () => {
    await dom.unmount();
  });

  const read = async <T>(use: () => T): Promise<T> => {
    const seen: T[] = [];
    const Reader: FunctionComponent = () => {
      seen.push(use());
      return null;
    };
    await act(() => dom.root.render(createElement(Reader)));
    return seen.at(-1) as T;
  };

  // protects=#4972: a workbook's cells and a deck's lines are marked only while the version checked is the one drawn; fails_when=an edited or newly saved file shows the old version's marks
  test("marks show only on the version that was checked", async () => {
    // Named apart from the import, as their styles have no types here.
    const sheet = "../../src/renderer/src/viewer/sheetCheck.tsx";
    const slides = "../../src/renderer/src/viewer/slides/slideCheck.tsx";
    const { useSheetCheck }: { useSheetCheck: UseSheetCheck } = await import(sheet);
    expect((await read(() => useSheetCheck(document_, CHECKED)))?.marks.get("Berths")?.size).toBe(
      1,
    );
    expect(await read(() => useSheetCheck(document_, "edited-version"))).toBeNull();

    const { useDeckCheck }: { useDeckCheck: UseDeckCheck } = await import(slides);
    const outlines = [
      { number: 1, title: mark.text, blocks: [], tables: [], charts: [], images: [], notes: [] },
    ] as never;
    const drawing = () => null;
    const deck = await read(() => useDeckCheck(document_, CHECKED, outlines, drawing).check);
    expect(deck?.slides.get(1)?.text.get("title")).toHaveLength(1);
    expect(
      await read(() => useDeckCheck(document_, "edited-version", outlines, drawing).check),
    ).toBeNull();
  });

  // protects=#4972: a wash is drawn only on the words its result was found in; fails_when=a line typed over keeps the wash of the words it had
  test("no wash stays on words that changed", async () => {
    const { HighlightedText } = await import("../../src/renderer/src/viewer/highlightedText");
    const ranges = [
      { start: 0, end: 24, check: { id: mark.checkId, wash: "unsupported", of: mark.text } },
    ];
    const washed = async (text: string) => {
      await act(() => dom.root.render(createElement(HighlightedText, { text, ranges })));
      expect(dom.container.textContent).toBe(text);
      return [...dom.container.querySelectorAll(".claim-wash--unsupported")].map(
        (each) => each.textContent,
      );
    };
    expect(await washed(mark.text)).toEqual([mark.text]);
    expect(await washed("The last berth is right.")).toEqual([]);
  });

  // protects=#4972: a file's card gives corrected words only for a result that needs a look and still stands; fails_when=they show on a result to check again, a supported one or the writer's own view, or when a Document kept inside its Folder gave them
  test("the suggested change shows only where the result needs a look and stands", async () => {
    const { fileCardChange } = await import("../../src/renderer/src/editor/fileCardContext");
    const change = { replace: "wrong", with: "right" };
    const given = (shown: object, unsupported?: object, kept: string | null = null) =>
      fileCardChange(
        {
          placeOf: () => null,
          beside: () => null,
          lineOf: () => null,
          openIn: null,
          isOffList: () => false,
          keptInside: () => kept,
        },
        { shown, check: { change, ...(unsupported && { unsupported }) } } as never,
      );
    expect(given({ state: "unsupported" })).toEqual(change);
    expect(given({ state: "contradicted" })).toEqual(change);
    for (const state of ["needs-recheck", "supported", "own-view", "kept", "checking"])
      expect(given({ state }), state).toBeNull();
    expect(given({ state: "unsupported" }, { word: "own-view" })).toBeNull();
    expect(given({ state: "contradicted" }, undefined, "Bay")).toBeNull();
  });
});
