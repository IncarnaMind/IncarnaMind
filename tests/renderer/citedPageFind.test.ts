import { act, createElement, createRef } from "react";
import { afterEach, expect, test } from "vitest";
import type { DrawnPage } from "../../src/shared/citedPage";
import { mountViewerDom } from "../helpers/viewerDom";

let mounted: Awaited<ReturnType<typeof mountViewerDom>> | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

test("a cited page's picture has its words laid over it, line by line, for Find and copying (#1464)", async () => {
  mounted = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  const { CitedPagePicture } = await import("../../src/renderer/src/viewer/CitedPagePicture");
  const { drawnText, placesOf } = await import("../../src/renderer/src/viewer/drawnText");
  const box = (x: number, y: number, width: number) => ({ x, y, width, height: 20 });
  const page: DrawnPage = {
    data: new Uint8Array([1, 2, 3]),
    type: "image/png",
    width: 800,
    height: 400,
    text: [
      { text: "Dredging ", box: box(40, 40, 120) },
      { text: "terms", box: box(160, 40, 80) },
      { text: "The tide window ", box: box(40, 80, 200) },
      { text: "closes at noon.", box: box(240, 80, 180) },
      { text: "潮汐窗口中午关闭。", box: box(40, 120, 300) },
    ],
  };
  const layer = createRef<HTMLDivElement>();
  await act(() =>
    mounted?.root.render(
      createElement(CitedPagePicture, {
        page,
        target: { documentId: "doc-1", request: 1 },
        name: "Harbour survey",
        textLayer: layer,
      }),
    ),
  );
  const host = layer.current;
  if (!host) throw new Error("No text layer.");
  expect(host.getAttribute("aria-hidden")).toBe("true");
  // One run for each piece of the page's text, placed where it was drawn; a line ends at its last.
  const spans = [...host.querySelectorAll(".textLayer span")];
  expect(spans.map((span) => span.textContent)).toEqual(page.text.map((run) => run.text));
  expect((spans[2] as HTMLElement).style.left).toBe("5%");
  expect((spans[2] as HTMLElement).style.top).toBe("20%");
  expect(drawnText(host).folded).toBe(
    "dredging terms\nthe tide window closes at noon.\n潮汐窗口中午关闭。",
  );
  expect(placesOf(drawnText(host), "window closes")).toHaveLength(1);
  expect(placesOf(drawnText(host), "潮汐")).toHaveLength(1);
  // A phrase over a line's end is found, as on a scanned PDF page; a word split over it isn't.
  expect(placesOf(drawnText(host), "terms the")).toHaveLength(1);
  expect(placesOf(drawnText(host), "termsthe")).toHaveLength(0);
});
