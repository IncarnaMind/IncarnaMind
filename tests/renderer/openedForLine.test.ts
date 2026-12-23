/**
 * A source opened from a checked file's line stops marking the sentence once the line was put right
 * (#5002): it reads otherwise, or needs no look any more.
 */
import { act, createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewerCitation } from "../../src/shared/documentViewer";
import { mountViewerDom } from "../helpers/viewerDom";

const file = vi.hoisted(() => ({ marks: null as object[] | null }));
vi.mock("../../src/renderer/src/fileCheck", () => ({
  useFileCheck: (documentId: string | null) =>
    documentId === "file" && file.marks ? { marks: file.marks } : null,
}));

const WRONG = "Neap tides come 9 days after spring tides.";
const QUOTE = "Neap tides come 7 days";
const citation: ViewerCitation = { check: "contradicted" };

const mounted: ReturnType<typeof mountViewerDom>[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
  file.marks = null;
});

/** The source shown at `quote`, once opened at `openedAt` for the wrong line. */
async function shown(openedAt: string, quote: string) {
  const dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  mounted.push(dom);
  const { checkedLine, sourceOpened, useSettledTarget } = await import(
    "../../src/renderer/src/viewer/openedForLine"
  );
  const { quoteMarkOf, quoteTone } = await import("../../src/renderer/src/viewer/quoteMark");
  sourceOpened("source", checkedLine("file", { text: WRONG }), openedAt);
  const tones: string[] = [];
  function Source() {
    const target = useSettledTarget({ documentId: "source", quote, citation, request: 1 });
    tones.push(`${quoteTone(target.citation)} ${quoteMarkOf(target.citation) ? "≠" : ""}`.trim());
    return null;
  }
  const draw = () => act(async () => dom.root.render(createElement(Source)));
  await draw();
  /** The same source opened at the same words from a Note. */
  const fromNote = () => act(async () => sourceOpened("source", null, openedAt));
  return { tones, draw, fromNote };
}

// protects=#5002: the source beside a checked file says what the file says now; fails_when=a corrected line's source is still boxed with ≠, or one still wrong loses its mark
test("a source is marked while the line it was opened for stands, and no longer", async () => {
  file.marks = [{ checkId: "1", text: WRONG, state: "contradicted" }];
  const { tones, draw } = await shown(QUOTE, QUOTE);
  expect(tones.at(-1)).toBe("contradicted ≠");
  // Being checked again, nothing says yet that it was put right.
  file.marks = [{ checkId: "2", text: WRONG, state: "checking" }];
  await draw();
  expect(tones.at(-1)).toBe("contradicted ≠");
  file.marks = [{ checkId: "3", text: WRONG.replace("9", "7"), state: "not-checked" }];
  await draw();
  expect(tones.at(-1)).toBe("none");
});

// protects=#5002: only the sentence opened from that line is let go; fails_when=another quote of the same source loses its mark with it
test("another quote of the source keeps its mark", async () => {
  file.marks = [];
  const { tones } = await shown(QUOTE, "Spring tides happen at new moon");
  expect(tones.at(-1)).toBe("contradicted ≠");
});

// protects=#5002: a Note's own Citation shows its check, whatever was put right in a file; fails_when=a contradicted Citation of a Note opens without its mark because a checked file's line was corrected
test("the same words opened from a Note keep their mark", async () => {
  file.marks = [];
  const { tones, fromNote } = await shown(QUOTE, QUOTE);
  expect(tones.at(-1)).toBe("none");
  await fromNote();
  expect(tones.at(-1)).toBe("contradicted ≠");
});
