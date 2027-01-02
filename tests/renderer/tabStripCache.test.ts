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
  const doc = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
  const band = doc.createElement("div") as unknown as HTMLElement;
  Object.defineProperty(band, "clientWidth", { value: bandWidth, configurable: true });
  const list = doc.createElement("div") as unknown as HTMLElement;
  const tab = doc.createElement("div") as unknown as HTMLElement;
  tab.dataset.tabSlot = "mind:1";
  list.append(tab);
  const controls = doc.createElement("div") as unknown as HTMLElement;
  Object.defineProperty(controls, "offsetWidth", { value: controlsWidth, configurable: true });
  const check = doc.createElement("span") as unknown as HTMLElement;
  check.className = "note-check";
  if (checkMode === "running") check.setAttribute("data-running", "");
  if (checkMode === "held") check.setAttribute("data-held", "");
  const ghost = doc.createElement("span") as unknown as HTMLElement;
  ghost.className = "note-check-ghost";
  const words = doc.createElement("span") as unknown as HTMLElement;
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
});
