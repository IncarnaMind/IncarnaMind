import { act, createElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { mountViewerDom } from "../helpers/viewerDom";

/** The bar's state, set by each test; the bar shows only its count. */
const bar = vi.hoisted(() => ({ open: false, searched: "" }));
vi.mock("../../src/renderer/src/viewer/useFindBar", async () => {
  const { createElement: element } = await import("react");
  return {
    useFindBar: () => ({
      open: bar.open,
      searched: bar.searched,
      navSeq: 0,
      navigate: () => undefined,
      toggle: () => undefined,
      bar: (count: number) => element("output", null, String(count)),
    }),
  };
});

let mounted: ReturnType<typeof mountViewerDom> | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  bar.open = false;
  bar.searched = "";
});

/** Each way a viewer draws its words: its own element each, or none while it loads. */
const WORDS: Record<string, string | null> = {
  "place A": "The tide turned. The tide rose.",
  loading: null,
  "place B": "The tide fell.",
  source: "**tide** and tide",
  formatted: "tide",
};

async function renderer() {
  mounted = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  // Nothing here lays words out, and linkedom's ranges can't be placed: only the count is read.
  const range = Object.getPrototypeOf(document.createRange());
  Object.assign(range, { setStart: () => undefined, setEnd: () => undefined });
  const { useDomFind } = await import("../../src/renderer/src/viewer/useDomFind");
  function Viewer({ showing }: { showing: string }) {
    const find = useDomFind();
    const words = WORDS[showing];
    return createElement(
      "div",
      null,
      find.bar,
      words === null ? null : createElement("p", { key: showing, ref: find.root }, words),
    );
  }
  const view = mounted;
  return {
    show: (showing: string) =>
      act(() => view.root.render(createElement(Viewer, { showing }))),
    count: () => view.container.querySelector("output")?.textContent,
  };
}

test("Find counts the cited place in front, not the one opened before it in the tab (#1464)", async () => {
  const { show, count } = await renderer();
  bar.open = true;
  bar.searched = "tide";
  await show("place A");
  expect(count()).toBe("2");
  await show("loading");
  await show("place B");
  expect(count()).toBe("1");
});

test("Find reads the words again when it opens after they changed while it was closed (#1464)", async () => {
  const { show, count } = await renderer();
  bar.open = true;
  bar.searched = "tide";
  await show("source");
  expect(count()).toBe("2");
  bar.open = false;
  await show("source");
  await show("formatted");
  bar.open = true;
  await show("formatted");
  expect(count()).toBe("1");
});
