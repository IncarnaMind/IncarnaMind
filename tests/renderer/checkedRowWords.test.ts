import { getSchema, type JSONContent } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import { expect, test } from "vitest";
import { CLAIM_CHECK_MARK, type ClaimCheckAttributes } from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { checkedRowWords } from "../../src/renderer/src/editor/rowResults";

const schema = getSchema(noteExtensions());

const checked = (text: string, judgedWith?: ClaimCheckAttributes["judgedWith"]): JSONContent => ({
  type: "text",
  text,
  marks: [
    {
      type: CLAIM_CHECK_MARK,
      attrs: {
        id: `check-${text}`,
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
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt: "2026-12-22T09:00:00.000Z",
        ...(judgedWith && { judgedWith }),
      },
    },
  ],
});

const paragraph = (content: JSONContent): JSONContent => ({
  type: "paragraph",
  content: [content],
});
const plain = (text: string): JSONContent => ({ type: "text", text });

// protects=a table row a file's check found wrong is named whole in the request to fix it and on its card, not by its first cell alone, while a cell a Note's own check judged keeps its own words (#4956); fails_when=the User's AI is asked to correct "Spring", or a Note's cell is named by its row
test("a row a file's check judged is named whole, any other result by its own words", () => {
  const file = { file: "f1" } as NonNullable<ClaimCheckAttributes["judgedWith"]>;
  const doc = schema.nodeFromJSON({
    type: "doc",
    content: [
      paragraph(checked("The ferry runs daily.", file)),
      {
        type: "table",
        content: [
          [checked("Spring", file), plain("120")],
          [plain("Autumn"), checked("95")],
          [plain("Winter"), checked("80", file)],
        ].map((cells) => ({
          type: "tableRow",
          content: cells.map((cell) => ({ type: "tableCell", content: [paragraph(cell)] })),
        })),
      },
    ],
  });
  const { claims } = claimsOf(doc, {
    footing: "not-yet-known",
    versions: null,
    folderId: null,
    scope: null,
  });
  const editor = { state: EditorState.create({ doc }) };
  expect(claims.map((claim) => checkedRowWords(editor, claim))).toEqual([
    null,
    "Spring | 120",
    null,
    null,
  ]);
});
