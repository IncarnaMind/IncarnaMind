import { Schema } from "@tiptap/pm/model";
import { expect, test, vi } from "vitest";
import { sentencesOf } from "../../src/renderer/src/editor/paragraphSentences";
import { referencesLeftOutOf } from "../../src/renderer/src/editor/referencesLeftOut";
import { blockLineKey, blockTextKey } from "../../src/shared/mindCheck";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    text: { group: "inline" },
    paragraph: { group: "block", content: "inline*", attrs: { id: { default: null } } },
    heading: { group: "block", content: "inline*", attrs: { id: { default: null } } },
  },
});
const paragraph = (id: string, text: string) =>
  schema.node("paragraph", { id }, [schema.text(text)]);

// protects=files without a reference list avoid splitting every line to count absent entries (#4374); fails_when=the count rescans each line
test("a file without a reference list needs no sentence reads", () => {
  const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
  try {
    for (const size of [1250, 5000]) {
      const root = schema.node(
        "doc",
        null,
        Array.from({ length: size }, (_, i) => paragraph(`line-${i}`, `Ordinary line ${i}.`)),
      );
      segment.mockClear();
      expect(referencesLeftOutOf(root, [])).toBe(0);
      expect(segment.mock.calls.length).toBe(0);
    }
  } finally {
    segment.mockRestore();
  }
});

test("a reference list counts its entries without reading unrelated lines", () => {
  const first = paragraph(
    "ref-1",
    "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
  );
  const second = paragraph(
    "ref-2",
    "[2] Bhatia, B. (2004). Harbour Dredging Survey. Ocean Journal, 8(1), 10-22.",
  );
  const key = sentencesOf(first)[0]?.key;
  if (!key) throw new Error("Missing reference sentence");
  const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
  try {
    for (const size of [1250, 5000]) {
      const root = schema.node("doc", null, [
        ...Array.from({ length: size }, (_, i) => paragraph(`line-${i}`, `Ordinary line ${i}.`)),
        schema.node("heading", { id: "heading" }, [schema.text("References")]),
        first,
        second,
      ]);
      segment.mockClear();
      expect(
        referencesLeftOutOf(root, [
          blockTextKey("ref-1", first.textContent),
          blockLineKey("ref-1", key),
        ]),
      ).toBe(1);
      expect(segment.mock.calls.length).toBeLessThanOrEqual(1);
    }
  } finally {
    segment.mockRestore();
  }
});
