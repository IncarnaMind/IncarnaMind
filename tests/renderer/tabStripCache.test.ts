import { DOMParser } from "linkedom";
import { describe, expect, test } from "vitest";
import {
  type FitCache,
  tryCachedStripFit,
} from "../../src/renderer/src/components/tabs/tabStripCache";

function makeStripDom({
  bandWidth = 420,
  controlsWidth = 140,
  ghostWords = "Checking 500/500…",
  checkMode = "running" as "rest" | "running" | "held",
} = {}) {
  const doc = new DOMParser().parseFromString(
    "<html><body></body></html>",
    "text/html",
  ) as unknown as Document;
  const band = doc.createElement("div");
  Object.defineProperty(band, "clientWidth", { value: bandWidth, configurable: true });
  const list = doc.createElement("div");
  const tab = doc.createElement("div");
  tab.dataset.tabSlot = "mind:1";
  list.append(tab);
  const controls = doc.createElement("div");
  Object.defineProperty(controls, "offsetWidth", { value: controlsWidth, configurable: true });
  const check = doc.createElement("span");
  check.className = "note-check";
  if (checkMode === "running") check.setAttribute("data-running", "");
  if (checkMode === "held") check.setAttribute("data-held", "");
  const ghost = doc.createElement("span");
  ghost.className = "note-check-ghost";
  const words = doc.createElement("span");
  words.className = "note-check-words";
  words.setAttribute("data-words", ghostWords);
  ghost.append(words);
  check.append(ghost);
  controls.append(check);
  band.append(list, controls);
  return { band, list, controls, tabs: [tab] };
}

function makeCache(overrides: Partial<FitCache> = {}): FitCache {
  return {
    bandWidth: 420,
    controlsWidth: 140,
    ghostWidth: 140,
    ghostWords: "Checking 500/500…",
    checkMode: "running",
    stepped: true,
    squeezed: false,
    shown: 0,
    scrollLeft: 0,
    first: 0,
    last: 0,
    room: 200,
    reservedRoom: 120,
    run: null,
    gap: 0,
    hiding: 0,
    measured: [{ left: 0, right: 160, name: { left: 10, right: 140 } }],
    ...overrides,
  };
}

describe("tryCachedStripFit", () => {
  test("reuses cache on same-tab progress ticks while running even when stepped", () => {
    const { band, list, controls, tabs } = makeStripDom({ checkMode: "running" });
    const cache = makeCache({ checkMode: "running", stepped: true });
    const hit = tryCachedStripFit(cache, list, band, controls, tabs, 0, 10, 0, 0);
    expect(hit).not.toBeNull();
    expect(hit?.cache).toBe(cache);
    expect(hit?.hiding).toBe(0);
  });

  test("invalidates when check mode, controls width, or strip width changes", () => {
    const cache = makeCache({ checkMode: "running", stepped: true });

    const heldDom = makeStripDom({ checkMode: "held" });
    expect(
      tryCachedStripFit(
        cache,
        heldDom.list,
        heldDom.band,
        heldDom.controls,
        heldDom.tabs,
        0,
        10,
        0,
        0,
      ),
    ).toBeNull();

    const widerControls = makeStripDom({ checkMode: "running", controlsWidth: 152 });
    expect(
      tryCachedStripFit(
        cache,
        widerControls.list,
        widerControls.band,
        widerControls.controls,
        widerControls.tabs,
        0,
        10,
        0,
        0,
      ),
    ).toBeNull();

    const resizedBand = makeStripDom({ checkMode: "running", bandWidth: 460 });
    expect(
      tryCachedStripFit(
        cache,
        resizedBand.list,
        resizedBand.band,
        resizedBand.controls,
        resizedBand.tabs,
        0,
        10,
        0,
        0,
      ),
    ).toBeNull();
  });

  test("invalidates when check mode returns to rest from held or running even with unchanged controls width", () => {
    for (const previous of ["held", "running"] as const) {
      const cache = makeCache({ checkMode: previous, stepped: false });
      const restDom = makeStripDom({ checkMode: "rest" });
      expect(
        tryCachedStripFit(
          cache,
          restDom.list,
          restDom.band,
          restDom.controls,
          restDom.tabs,
          0,
          10,
          0,
          0,
        ),
      ).toBeNull();
    }
  });

  test("misses when asked to reveal the shown tab after it was scrolled out of view", () => {
    const { band, list, controls, tabs } = makeStripDom({ checkMode: "rest" });
    const cache = makeCache({
      checkMode: "rest",
      stepped: true,
      shown: 2,
      first: 0,
      last: 0,
      scrollLeft: 0,
      hiding: 2,
      measured: [
        { left: 0, right: 160, name: { left: 10, right: 140 } },
        { left: 160, right: 320, name: { left: 170, right: 300 } },
        { left: 320, right: 480, name: { left: 330, right: 460 } },
      ],
    });
    const threeTabs = [...tabs, ...tabs, ...tabs];
    expect(tryCachedStripFit(cache, list, band, controls, threeTabs, 2, 0, 0, 2)).toBeNull();
  });

  test("updates cache.hiding when a cached refit changes the hidden tab count", () => {
    const { band, list, controls, tabs } = makeStripDom({ checkMode: "rest" });
    const fourTabs = [...tabs, ...tabs, ...tabs, ...tabs];
    const cache = makeCache({
      checkMode: "rest",
      stepped: false,
      shown: 0,
      first: 0,
      last: 2,
      room: 320,
      reservedRoom: 320,
      scrollLeft: 0,
      hiding: 1,
      run: 320,
      gap: 0,
      measured: [
        { left: 0, right: 110, name: { left: 8, right: 98 } },
        { left: 110, right: 220, name: { left: 118, right: 208 } },
        { left: 220, right: 330, name: { left: 228, right: 318 } },
        { left: 330, right: 440, name: { left: 338, right: 428 } },
      ],
    });
    const first = tryCachedStripFit(cache, list, band, controls, fourTabs, 3, 10, 0, 3);
    expect(first).not.toBeNull();
    expect(cache.hiding).toBe(first?.hiding);
    const second = tryCachedStripFit(
      cache,
      list,
      band,
      controls,
      fourTabs,
      3,
      10,
      first?.restedAt ?? 0,
      3,
    );
    expect(second?.hiding).toBe(first?.hiding);
  });
});
