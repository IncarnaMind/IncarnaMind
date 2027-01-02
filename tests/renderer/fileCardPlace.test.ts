import { parseHTML } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { claimCardPlace } from "../../src/renderer/src/editor/claimCardPlace";
import { clearOfTheSource } from "../../src/renderer/src/editor/fileCardPlace";

afterEach(() => vi.unstubAllGlobals());

type Box = [left: number, top: number, right: number, bottom: number];

function page(html: string, boxes: Record<string, Box>): Document {
  const { document, Element, HTMLElement } = parseHTML(`<html><body>${html}</body></html>`);
  vi.stubGlobal("document", document);
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("HTMLElement", HTMLElement);
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  for (const [id, [left, top, right, bottom]] of Object.entries(boxes)) {
    const each = document.getElementById(id) as unknown as HTMLElement;
    each.getBoundingClientRect = () =>
      ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;
  }
  return document;
}

const DRAFT = `<div data-testid="tab-group" id="draft">
  <span id="mark" class="claim-mark" data-claim="c-1"></span>
  <span id="one" data-file-check="c-1 c-2"></span><span id="two" data-file-check="c-1"></span>
</div>`;
const SOURCE = '<div data-testid="tab-group" id="source"></div>';
const BOXES: Record<string, Box> = {
  draft: [550, 40, 1090, 560],
  mark: [586, 241, 605, 259],
  one: [630, 244, 993, 256],
  two: [630, 257, 700, 269],
};

const named = (steps: ReturnType<typeof clearOfTheSource>) => steps.map((each) => each.name);

/** What the card's place takes the mark for: the lines it goes under or over. */
async function reference(document: Document, given: { y: number; height: number }) {
  const mark = document.getElementById("mark") as unknown as Element;
  const step = clearOfTheSource(mark).find((each) => each.name === "clearOfTheSentence");
  const rects = { reference: { x: 586, width: 19, ...given }, floating: {} };
  const said = await step?.fn({ rects } as never);
  return said?.reset;
}

// protects=a checked file's card never covers its own sentence nor the source beside it;
// fails_when=only the mark's line counts, or the rule reaches a file on its own or a Note's card;
// no_claim=where the card lands on a real screen, which e2e/officeLaptop.spec.ts looks at.
describe("a file's card with its source beside it", () => {
  test("goes under or over every line of its sentence", async () => {
    const document = page(SOURCE + DRAFT, { ...BOXES, source: [0, 40, 548, 560] });
    expect(await reference(document, { y: 241, height: 18 })).toMatchObject({
      rects: { reference: { x: 586, y: 241, width: 19, height: 28 } },
    });
    expect(await reference(document, { y: 241, height: 28 })).toBeUndefined();
  });

  test("stays inside its own pane in a file on its own and with a file on its right", () => {
    const alone = page(DRAFT, BOXES);
    expect(named(clearOfTheSource(alone.getElementById("mark") as unknown as Element))).toEqual([
      "asWideAsItsHalf",
      "clearOfTheSentence",
      "inItsOwnHalf",
    ]);
    const right = page(DRAFT + SOURCE, { ...BOXES, source: [1092, 40, 1600, 560] });
    expect(named(clearOfTheSource(right.getElementById("mark") as unknown as Element))).toEqual([
      "asWideAsItsHalf",
      "clearOfTheSentence",
      "inItsOwnHalf",
    ]);
  });

  test("leaves a Note's card to the Note's own column", () => {
    const note = DRAFT.replace("<span id", '<div class="mind-tab-page"><span id').replace(
      "</div>",
      "</div></div>",
    );
    const document = page(SOURCE + note, { ...BOXES, source: [0, 40, 548, 560] });
    const mark = document.getElementById("mark") as unknown as Element;
    expect(named(claimCardPlace(mark))).not.toContain("inItsOwnHalf");
  });
});
