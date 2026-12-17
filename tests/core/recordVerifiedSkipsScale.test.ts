import { expect, test, vi } from "vitest";
import * as Y from "yjs";
import { recordVerifiedSkips } from "../../src/core/answers/checks/opinions";
import { readMindCheck, sentenceKey } from "../../src/shared/mindCheck";

// protects=sorting claims and skipped lines remains linear as a file grows (#4374); fails_when=every line is compared with every claim
test("a fourfold increase in lines keeps claim lookups proportional", () => {
  const run = (size: number) => {
    const doc = new Y.Doc();
    const settings = doc.getMap("settings");
    const lines = Array.from({ length: size }, (_, index) => ({
      element: new Y.XmlElement("paragraph"),
      blockId: `block-${index}`,
      text: `Text number ${index}.`,
      occurrence: 0,
    }));
    let lookups = 0;
    const claims = lines
      .filter((_, index) => index % 5 < 2)
      .map((line) => ({
        get blockId() {
          lookups += 1;
          return line.blockId;
        },
        text: line.text,
        occurrence: line.occurrence,
      }));
    recordVerifiedSkips(settings, "2026-12-14T00:00:00.000Z", lines, claims, [], false);
    const skipped = readMindCheck(settings)?.skipped ?? [];
    expect(skipped).toHaveLength((size * 3) / 5);
    expect(skipped).not.toContain(sentenceKey("Text number 0."));
    expect(skipped).toContain(sentenceKey("Text number 2."));
    doc.destroy();
    return lookups;
  };
  const small = run(1250);
  const large = run(5000);
  expect(small).toBeGreaterThan(0);
  expect(large).toBeLessThanOrEqual(small * 5);
});

test("another line in a claimed block is still skipped", () => {
  const doc = new Y.Doc();
  const settings = doc.getMap("settings");
  const element = new Y.XmlElement("paragraph");
  const lines = ["Claim.", "A label."].map((text) => ({
    element,
    blockId: "block",
    text,
    occurrence: 0,
  }));
  recordVerifiedSkips(
    settings,
    "2026-12-14T00:00:00.000Z",
    lines,
    [{ blockId: "block", text: "Claim." }],
    [],
    false,
  );
  expect(readMindCheck(settings)?.skipped).toEqual([sentenceKey("A label.")]);
  doc.destroy();
});

test("cell-only groups leave an existing skip record untouched", () => {
  const doc = new Y.Doc();
  const settings = doc.getMap("settings");
  recordVerifiedSkips(settings, "2026-12-14T00:00:00.000Z", [], [], [], true);
  const cell = new Y.XmlElement("tableCell");
  const element = new Y.XmlElement("paragraph");
  doc.getXmlFragment("blocks").insert(0, [cell]);
  cell.insert(0, [element]);
  const line = { element, blockId: "cell", text: "A cell.", occurrence: 0 };
  const write = vi.spyOn(settings, "set");
  for (let group = 0; group < 4; group++)
    recordVerifiedSkips(settings, "2026-12-14T00:00:00.000Z", [line], [], [], true);
  expect(write).not.toHaveBeenCalled();
  const heading = {
    element: new Y.XmlElement("heading"),
    blockId: "heading",
    text: "Notes",
    occurrence: 0,
  };
  recordVerifiedSkips(settings, "2026-12-14T00:00:00.000Z", [heading], [], [], true);
  write.mockClear();
  for (let group = 0; group < 4; group++)
    recordVerifiedSkips(settings, "2026-12-14T00:00:00.000Z", [heading], [], [], true);
  expect(write).not.toHaveBeenCalled();
  doc.destroy();
});
