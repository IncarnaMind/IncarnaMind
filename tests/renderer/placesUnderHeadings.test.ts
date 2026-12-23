/** What a file's check card names above its rows (#5040): a heading, a sheet or a PDF's page. */
import { act, createElement } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import { mountViewerDom } from "../helpers/viewerDom";

const mocks = vi.hoisted(() => {
  // React checks canUseDOM and `"oninput" in document` once as react-dom loads (#2302).
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
  return { readVersionText: vi.fn() };
});

let mounted: ReturnType<typeof mountViewerDom>;
beforeAll(() => {
  mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), mocks);
});
afterEach(() => act(() => mounted.root.render(null)));
afterAll(() => mounted.unmount());

const place = (
  checkId: string,
  state: FileCheckMark["state"],
  at: { page?: number; under?: string },
): FileCheckMark => ({
  checkId,
  state,
  blockId: null,
  text: checkId,
  page: at.page ?? null,
  ...(at.under !== undefined && { under: at.under }),
  heading: "claim.state.not-checked",
  quiet: false,
  wash: null,
});

/** The card's list as its lines read, a heading as "# Page 1". */
async function linesOf(kind: string, marks: FileCheckMark[], language = "en"): Promise<string[]> {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const list = "../../src/renderer/src/viewer/FileCheckList.tsx";
  const { FileCheckList } = await import(list);
  const file = {
    checkDoc: {
      targetId: "file:report",
      of: { kind: "file", documentId: "report", contentHash: "checked" },
    },
    marks,
    cellNames: {},
    verification: null,
  } as unknown as FileCheckView;
  await act(async () => {
    useAppStore.setState({ documents: [], settings: { language, device: {} } as never });
    mounted.root.render(
      createElement(FileCheckList, {
        kind,
        file,
        everyResult: false,
        goTo: () => undefined,
        onShown: () => undefined,
      }),
    );
  });
  const lines = mounted.container.querySelectorAll(
    '[data-testid="file-check-heading"], .file-check-words',
  );
  return [...lines].map((each) =>
    each.className === "file-check-words" ? (each.textContent ?? "") : `# ${each.textContent}`,
  );
}

describe("what stands above the rows of a file's check card", () => {
  const marks = [
    place("partly", "look", { page: 1, under: "Costs" }),
    place("total", "contradicted", { page: 2, under: "Costs" }),
    place("sum", "contradicted", { page: 2, under: "Costs" }),
    place("missing", "look", { page: 3, under: "Outlook" }),
  ];

  // protects=a PDF's card lists its places, each under the name its page prints, as a Citation to it says (#5040); fails_when=a PDF has no list, or its pages go by their place in the file where they print another name
  test.each([
    { language: "en", pages: ["# Page 1", "# Page i", "# Page 2"] },
    { language: "zh-CN", pages: ["# 第 1 页", "# 第 i 页", "# 第 2 页"] },
  ])("a PDF's page, as it prints it ($language)", async ({ language, pages }) => {
    mocks.readVersionText.mockResolvedValue({
      pages: [
        { page: 1, label: { printed: "i" } },
        { page: 2, label: { printed: "1" } },
        { page: 3, label: { printed: "2" } },
      ],
    });
    const [first, roman, second] = pages;
    expect(await linesOf("pdf", marks, language)).toEqual([
      first,
      "total",
      "sum",
      roman,
      "partly",
      second,
      "missing",
    ]);
    expect(mocks.readVersionText).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "report", contentHash: "checked" }),
    );
  });

  // protects=a PDF that prints no names, or whose names can't be read, still says which page (#5040); fails_when=its rows stand under nothing
  test("a PDF's page number where it prints none", async () => {
    const numbered = ["# Page 2", "total", "sum", "# Page 1", "partly", "# Page 3", "missing"];
    mocks.readVersionText.mockResolvedValue({ pages: [{ page: 1, label: null }] });
    expect(await linesOf("pdf", marks)).toEqual(numbered);
    await act(() => mounted.root.render(null));
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.readVersionText.mockRejectedValue(new Error("The text is gone."));
    expect(await linesOf("pdf", marks)).toEqual(numbered);
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });

  // protects=a Word file's and a web page's rows stand under their headings, named once, and a file without headings gets none made up (#5040); fails_when=the heading comes back on each row, or a page is named that the file doesn't have
  test("a heading, once above its rows, and nothing where there is none", async () => {
    for (const kind of ["word", "web"])
      expect(await linesOf(kind, marks)).toEqual([
        "# Costs",
        "total",
        "sum",
        "partly",
        "# Outlook",
        "missing",
      ]);
    expect(await linesOf("web", [place("alone", "look", {})])).toEqual(["alone"]);
  });
});
