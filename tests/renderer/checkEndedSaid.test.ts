import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CheckButton } from "../../src/renderer/src/editor/CheckButton";
import type { CheckButtonView } from "../../src/renderer/src/editor/checkButtonState";

let currentLanguage: "en" | "zh-CN" = "en";
vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: string) => key,
  useLanguage: () => currentLanguage,
}));

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: globalThis,
  HTMLIFrameElement: class {},
  document: dom,
  HTMLElement: dom.defaultView.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const view = (over: Partial<CheckButtonView>): CheckButtonView => ({
  kind: "look",
  words: "2 need a look",
  count: null,
  short: "2",
  title: "2 need a look",
  tone: "neutral",
  mark: "check",
  fresh: false,
  widest: "",
  ...over,
});
const RUNNING = view({ kind: "checking", words: "Checking…", title: "Checking…", mark: "running" });

let root: Root;
let container: HTMLElement;

const draw = (of: string, now: CheckButtonView) =>
  act(async () =>
    root.render(
      createElement(CheckButton, {
        of,
        view: now,
        open: false,
        onPress: () => undefined,
        onStop: null,
        place: "line",
      }),
    ),
  );
const said = async () => {
  await act(async () => vi.advanceTimersByTime(2000));
  return container.querySelector("[data-testid=note-check-said]")?.textContent;
};

beforeEach(() => {
  currentLanguage = "en";
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/* protects=the end of a check is said for the file it ran on;
   fails_when=a preview tab goes on to the next file during a run and its older result is read out;
   no_claim=how a screen reader voices it. */
test("says what a check ended in, and nothing when the button goes on to another file", async () => {
  await draw("file-1", RUNNING);
  expect(await said()).toBe("");
  await draw("file-1", view({}));
  expect(await said()).toBe("2 need a look");

  await draw("file-1", RUNNING);
  await draw("file-2", view({ words: "Checked", title: "Checked" }));
  expect(await said()).toBe("");
});

test("clears a prior announcement when the interface language changes", async () => {
  await draw("file-1", RUNNING);
  await draw("file-1", view({}));
  expect(await said()).toBe("2 need a look");

  currentLanguage = "zh-CN";
  await draw("file-1", view({ words: "2 处需查看", title: "2 处需查看" }));
  expect(await said()).toBe("");
});
