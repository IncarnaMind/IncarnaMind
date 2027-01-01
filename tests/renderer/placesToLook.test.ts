import { afterAll, describe, expect, test, vi } from "vitest";
import type { ClaimCheckAttributes } from "../../src/core/api";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = {
      oninput: null,
      createElement: () => ({ oninput: null, style: {} }),
    };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

const mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }));
afterAll(() => mounted.unmount());

// Through a variable, so TypeScript doesn't pull the viewers in.
const viewer = "../../src/renderer/src/viewer";
const { placesBeside } = await import(`${viewer}/fileClaims`);
const { goOnAfter, lookOrder } = await import(`${viewer}/lookOrder`);
const { lookedAt, rowWords } = await import(`${viewer}/rowWords`);

const mark = (checkId: string, state: string) => ({ checkId, state, page: 1, text: checkId });
const marks = [
  mark("partly", "look"),
  mark("fine", "supported"),
  mark("total", "contradicted"),
  mark("sum", "contradicted"),
  mark("missing", "look"),
];
const order = lookOrder({ marks }, String, "en");
const beside = (checkId: string, shown = marks) => placesBeside(order, shown, checkId);

describe("the places of a file's check that need a look (#5040)", () => {
  // protects=what is wrong comes before what is unsure, in the card, Previous, Next and the count alike; fails_when=a contradicted total waits behind the small places before it
  test("the contradicted come first, each kind in the file's order", () => {
    expect(order.map((each: { checkId: string }) => each.checkId)).toEqual([
      "total",
      "sum",
      "partly",
      "missing",
    ]);
  });

  // protects=Previous and Next go round the card's own order and say where one is; fails_when=they stop at an end, go to a supported sentence, or count something else than the card does
  test("Previous and Next go round them and say which one it is", () => {
    expect(beside("total")).toEqual({
      next: "sum",
      previous: "missing",
      at: { place: 1, count: 4 },
    });
    expect(beside("missing")).toEqual({
      next: "total",
      previous: "partly",
      at: { place: 4, count: 4 },
    });
    expect(placesBeside(order.slice(0, 1), marks, "total")).toBeNull();
  });

  // protects=a place whose source changed since is still gone to, as the card counts it (#5027); fails_when=the card says 5 need a look and Next shows 4
  test("one out of date is among them, after the rest; one that was supported is not", () => {
    const changed = [{ ...mark("old", "recheck"), outdatedLook: true }, ...marks];
    const all = lookOrder({ marks: [mark("fine then", "recheck"), ...changed] }, String, "en");
    expect(all.map((each: { checkId: string }) => each.checkId)).toEqual([
      "total",
      "sum",
      "partly",
      "missing",
      "old",
    ]);
    expect(placesBeside(all, changed, "missing")?.next).toBe("old");
    expect(placesBeside(all, changed, "fine")?.previous).toBe("partly");
  });

  // protects=a supported sentence's card leads to the nearest places in the file, with no count; fails_when=it goes to the list's first or pretends to be one of them
  test("from a sentence that needs no look they go to the nearest", () => {
    expect(beside("fine")).toEqual({ next: "total", previous: "partly", at: null });
  });

  // protects=a workbook result without a cell is passed over; fails_when=Next goes where nothing can be shown
  test("a place the viewer can't show is passed over, and still counted", () => {
    const shown = marks.filter((each) => each.checkId !== "sum");
    expect(beside("total", shown)).toEqual({
      next: "partly",
      previous: "missing",
      at: { place: 1, count: 4 },
    });
  });

  // protects=the count goes on where one stopped the day before; fails_when=it starts at the first again, or loses its place when that one was put right
  test("the count goes on after the place last gone to", () => {
    const goesOnTo = (looked?: { checkId: string; rank: number; at: number }) =>
      goOnAfter(order, looked)?.checkId;
    expect(goesOnTo()).toBe("total");
    expect(goesOnTo({ checkId: "sum", rank: 0, at: 3 })).toBe("partly");
    expect(goesOnTo({ checkId: "missing", rank: 1, at: 4 })).toBe("total");
    expect(goesOnTo({ checkId: "gone", rank: 0, at: 3 })).toBe("sum");
    expect(goesOnTo({ checkId: "gone", rank: 1, at: 1 })).toBe("missing");
    expect(goesOnTo({ checkId: "gone", rank: 1, at: 9 })).toBe("total");
    expect(goOnAfter([], { checkId: "gone", rank: 0, at: 0 })).toBeUndefined();
  });
});

const check = (over: Partial<ClaimCheckAttributes>) =>
  ({ text: "", parts: undefined, evidence: null, ...over }) as ClaimCheckAttributes;

describe("what a row of a file's check card shows of a long sentence (#5040)", () => {
  const longEn =
    "The crew that moved the pumps to the lower hall in the spring, and that stayed on through the summer to finish the roof, sent 64,633 samples to the laboratory in 2025.";
  const longZh =
    "春天把水泵移到下层大厅、夏天又留下来完成新厂房屋面施工的那个班组，在整个施工期间一直与调度室保持联系，2025年共向实验室送检水样64,633份。";

  // protects=the wrong figure is always among the words a row shows; fails_when=the row is cut before it
  test.each([
    ["en", longEn],
    ["zh-CN", longZh],
  ])("starts near the wrong figure, %s", (_language, words) => {
    const change = { replace: words, with: words.replace("64,633", "66,433") };
    const at = lookedAt(words, check({ change } as never));
    expect("64,633").toContain(words.slice(at.start, at.end));
    const row = rowWords(words, at);
    expect(row.startsWith("…")).toBe(true);
    expect(row).toContain("64,633");
    expect(row.indexOf("64,633")).toBeLessThan(40);
    expect(words).toContain(row.slice(1));
  });

  // protects=a long question never pushes its wrong answer off the row; fails_when=the row is cut around 是 in the question, or not at all
  test("a form's row is shown around its wrong answer", () => {
    const question = `是否允许员工在客户现场单独作业？${"请说明贵公司的有关规定。".repeat(5)}`;
    const cells = ["17", question, "是"];
    const words = cells.join(" · ");
    const at = lookedAt(words, check({ change: { replace: "是", with: "否" } } as never), cells);
    expect(at).toEqual({ start: words.length - 1, end: words.length });
    expect(rowWords(words, at)).toMatch(/^….* · 是$/u);
  });

  test("a sentence whose figure comes early is not cut", () => {
    const words = `At Fenby 95,317 tankers went out, ${"after a long spell with one line closed ".repeat(3)}.`;
    const change = { replace: words, with: words.replace("95,317", "93,517") };
    expect(rowWords(words, lookedAt(words, check({ change } as never)))).toBe(words);
  });

  test("with no suggested change, the part or the figure its quotes don't give", () => {
    const part = "It cost 48.6 million euros";
    const words = `The board approved the plan in the spring. ${part}.`;
    const start = words.indexOf(part);
    const parts = [
      { span: { start: 0, end: 41 }, verdict: "supported", kind: "fact", evidence: [] },
      {
        span: { start, end: start + part.length },
        verdict: "contradicted",
        kind: "fact",
        evidence: [],
      },
    ];
    const inPart = lookedAt(words, check({ text: words, parts } as never));
    expect(words.slice(inPart.start, inPart.end)).toBe(part);
    const evidence = { quote: "The board approved it. It cost 46.8 million euros." };
    const figure = lookedAt(words, check({ text: words, evidence } as never));
    expect(words.slice(figure.start, figure.end)).toBe("48.6");
    expect(lookedAt(words, check({ text: words }))).toBeNull();
  });
});
