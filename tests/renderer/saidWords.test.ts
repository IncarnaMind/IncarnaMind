import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import {
  CITATION_NODE,
  type CitationAttributes,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
} from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { rowAt } from "../../src/renderer/src/editor/rowResults";
import { saidOf } from "../../src/renderer/src/editor/saidWords";

const schema = getSchema(noteExtensions());
const CONTEXT = {
  footing: "not-yet-known",
  versions: null,
  folderId: null,
  scope: null,
} as const;

const check = (text: string): ClaimCheckAttributes => ({
  id: "check",
  request: "r1",
  action: "check-against-documents",
  state: "contradicted",
  reason: null,
  detail: null,
  providerId: null,
  modelId: null,
  text,
  evidence: null,
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [],
  excluded: [],
  checkedAt: "2026-10-12T09:00:00.000Z",
});

const raised = (words: string, extra: object[] = []): JSONContent => ({
  type: "text",
  text: words,
  marks: [{ type: "superscript" }, ...(extra as [])],
});

/** The one checked sentence of a Note, as the card's name and a request to an AI say it. */
function said(runs: readonly (string | JSONContent)[], words: string): string | undefined {
  const mark = { type: CLAIM_CHECK_MARK, attrs: check(words) };
  const content = runs.map((run) =>
    typeof run === "string"
      ? { type: "text", text: run, marks: [mark] }
      : run.type === "text"
        ? { ...run, marks: [...(run.marks ?? []), mark] }
        : run,
  );
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [{ type: "paragraph", attrs: { id: "a" }, content }],
  });
  const claim = claimsOf(doc, CONTEXT).claims[0];
  return claim && saidOf(claim);
}

describe("a sentence with a raised figure, as its card and a request to an AI say it (#5037)", () => {
  // protects=a power is shown and sent as a power, in English and Chinese; fails_when=10² reaches the card or the AI as 102
  test.each([
    [
      ["The tank held 10", raised("2"), " litres."],
      "The tank held 102 litres.",
      "The tank held 10² litres.",
    ],
    [["水箱装有10", raised("2"), "升水。"], "水箱装有102升水。", "水箱装有10²升水。"],
  ])("%#", (runs, words, shown) => {
    expect(said(runs, words)).toBe(shown);
  });

  // protects=a footnote's own number never becomes a power; fails_when=a Citation or a footnote after a figure is read as raised digits
  test("a Citation after a figure adds nothing to it", () => {
    const citation = {
      type: CITATION_NODE,
      attrs: {
        passageId: null,
        documentId: "d",
        documentName: "d",
        contentHash: "v1",
        pageFrom: 2,
        pageTo: 2,
        location: null,
        quote: "It sold 102 boats.",
        check: "found",
        checkReason: null,
      } satisfies CitationAttributes,
    };
    expect(
      said(["It sold 102", citation, " boats."], "It sold 102 boats.")?.replace("\uFFFC", ""),
    ).toBe("It sold 102 boats.");
  });

  test("a table's row keeps the power in its cell", () => {
    const cell = (content: JSONContent[]) => ({
      type: "tableCell",
      content: [{ type: "paragraph", content }],
    });
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                cell([{ type: "text", text: "Cells" }]),
                cell([{ type: "text", text: "3 × 10" }, raised("6")]),
              ],
            },
          ],
        },
      ],
    });
    let at = 0;
    doc.descendants((node, pos) => {
      if (at === 0 && node.isText) at = pos;
    });
    expect(rowAt({ state: { doc } } as never, at)).toBe("Cells | 3 × 10⁶");
  });
});
