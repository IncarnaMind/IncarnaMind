/**
 * The references line in a file's Check card (#4382): while the Check runs it offers nothing, as
 * the model hasn't said yet which lines are entries; once it ends, it says how many lines under the
 * references aren't sent, in English and Simplified Chinese, with or without entries to look up.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = {
      oninput: null,
      documentElement: { style: {} },
      createElement: () => ({ oninput: null, style: {} }),
    };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

let dom: ReturnType<typeof mountViewerDom>;

beforeEach(() => {
  dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await dom.unmount();
});

async function lineOf(
  lang: "en" | "zh-CN",
  props: { count: number; withheld: number; waiting: boolean },
) {
  vi.stubGlobal("navigator", { languages: [lang] });
  const { ReferencesLine } = await import("../../src/renderer/src/editor/ReferencesLine");
  await act(async () => {
    dom.root.render(
      createElement(ReferencesLine, { mindId: "file:withheld", onShow: vi.fn(), ...props }),
    );
  });
  const text = (id: string) =>
    dom.container.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
  return { check: text("references-check"), withheld: text("references-withheld") };
}

describe("the lines under the references the check doesn't send (#4382)", () => {
  // protects=while the file's Check runs, the line shows no button and no count, as the model's answer isn't in; fails_when=Check references can be pressed before the Check ends
  test("waits while the Check runs", async () => {
    expect(await lineOf("en", { count: 2, withheld: 1, waiting: true })).toEqual({
      check: null,
      withheld: null,
    });
  });

  // protects=the User is told in plain words how many lines aren't sent, beside the button and with no entry to send at all, in both languages; fails_when=the count is missing, wrong, or shown when none is held back
  test.each([
    [
      "en",
      2,
      1,
      "Check references",
      "1 line under the references isn’t sent: it’s checked as a sentence.",
    ],
    ["en", 0, 3, null, "3 lines under the references aren’t sent: they’re checked as sentences."],
    ["en", 2, 0, "Check references", null],
    ["zh-CN", 2, 1, "核对参考文献", "参考文献下有 1 行不发送，作为句子核对。"],
    ["zh-CN", 0, 3, null, "参考文献下有 3 行不发送，作为句子核对。"],
  ] as const)("%s: %i to send, %i not sent", async (lang, count, withheld, check, said) => {
    expect(await lineOf(lang, { count, withheld, waiting: false })).toEqual({
      check,
      withheld: said,
    });
  });
});
