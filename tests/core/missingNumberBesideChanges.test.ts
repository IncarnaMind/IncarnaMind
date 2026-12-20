import { describe, expect, onTestFinished, test } from "vitest";
import * as Y from "yjs";
import { createElement } from "../../src/core/answers/blocks";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { paragraphPlaces } from "../../src/core/proposals/placed";
import type { MarkJSON, NodeJSON } from "../../src/shared/blockJson";
import { markKeyOf } from "../../src/shared/markKeys";
import { pendingProposals } from "../../src/shared/proposals";
import { setUpWithDocuments } from "../helpers/citations";
import { type EditCall, editingModel, plainOf } from "../helpers/editing";
import {  resolveChanges, shownWithChanges, writeMind } from "../helpers/minds";

/** The editor's one character for an inline node, the mark among them (`shownWithChanges`). */
const MARK = String.fromCodePoint(0xfffc);

const removes = (request: string): MarkJSON[] => [
  { type: "proposalDelete", attrs: { id: `${request}-removes`, request } },
];
const adds = (request: string): MarkJSON[] => [
  { type: "proposalInsert", attrs: { id: `${request}-adds`, request } },
];
const text = (value: string, marks?: MarkJSON[]): NodeJSON => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});
const mark: NodeJSON = { type: "missingNumber" };

function paragraphOf(content: NodeJSON[]): Y.XmlFragment {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  blocks.push([createElement({ type: "paragraph", attrs: { id: "p" }, content })]);
  return blocks;
}

describe("a paragraph read for a request's own change, as paragraphPlaces says it is", () => {
  const waiting = paragraphOf([
    text("Revenue rose. "),
    text("Costs fell. ", removes("r1")),
    text("Margins held. ", adds("r2")),
    text("Growth was "),
    mark,
    text("."),
  ]);
  const read = (...content: NodeJSON[]) => paragraphPlaces(paragraphOf(content), null);

  test("the Note keeps each change under a key of its own", () => {
    const keys = ((waiting.get(0) as Y.XmlElement).get(0) as Y.XmlText)
      .toDelta()
      .flatMap((run: { attributes?: Record<string, unknown> }) =>
        Object.keys(run.attributes ?? {}),
      );
    expect(keys).toEqual([
      markKeyOf("proposalDelete", "r1-removes"),
      markKeyOf("proposalInsert", "r2-adds"),
    ]);
  });

  test("with r1's change accepted: its words gone, the words r2 adds not there yet", () => {
    expect(paragraphPlaces(waiting, "r1")).toEqual(
      read(text("Revenue rose. Growth was "), mark, text(".")),
    );
  });

  test("with r2's change accepted: its words there, the words r1 takes out still there", () => {
    expect(paragraphPlaces(waiting, "r2")).toEqual(
      read(text("Revenue rose. Costs fell. Margins held. Growth was "), mark, text(".")),
    );
  });

  test("with the change of a request that wrote neither: the words r1 takes out stay, r2's aren't there", () => {
    expect(paragraphPlaces(waiting, "r3")).toEqual(
      read(text("Revenue rose. Costs fell. Growth was "), mark, text(".")),
    );
  });

  test("with no request: the paragraph as it holds, changes and all", () => {
    expect(paragraphPlaces(waiting, null)).toEqual(
      read(text("Revenue rose. Costs fell. Margins held. Growth was "), mark, text(".")),
    );
  });
});



describe.each([
  ["en", "[number missing]"],
  ["zh-CN", "[缺少数字]"],
] as const)(
  "Edit with AI over a stretch after changes waiting in its paragraph, interface in %s",
  (language, words) => {
    const paragraph: NodeJSON[] = [
      text("Revenue rose. "),
      text("Costs fell. ", removes("r1")),
      text("Margins held. ", adds("r2")),
      text("Growth was "),
      mark,
      text(" in 2026 and 9% in 2025."),
    ];

    async function editing(reply: (passage: string) => string) {
      const calls: EditCall[] = [];
      const set = await setUpWithDocuments(
        editingModel((call) => reply(call.passage), calls),
        [],
      );
      onTestFinished(() => set.core.close());
      if (language === "zh-CN") await set.core.updateSettings({ user: { language } });
      writeMind(set.client, [{ type: "paragraph", attrs: { id: "growth" }, content: paragraph }]);
      await set.client.settled();
      const plain = plainOf(set.client, "growth");
      const from = plain.indexOf("Growth");
      const result = await set.core.editWithAi({
        requestId: "edit-1",
        mindId: set.mind.id,
        from: { blockId: "growth", offset: from },
        to: { blockId: "growth", offset: plain.length },
        text: plain.slice(from),
        action: "shorten",
      });
      await set.client.settled();
      return { ...set, result, calls };
    }

    const unchanged = `Revenue rose. [-Costs fell. -]{+Margins held. +}Growth was ${MARK} in 2026 and 9% in 2025.`;

    test("a reply that keeps the mark lands, the changes waiting before it left alone", async () => {
      const { client, calls, result } = await editing((passage) =>
        passage.replace(" in 2026 and", ";"),
      );
      expect(calls[0]?.passage).toBe(`Growth was ${words} in 2026 and 9% in 2025.`);
      expect(result.kind).toBe("proposed");
      if (result.kind !== "proposed") return;
      const own = new Set(
        pendingProposals(client.blocks)
          .filter((each) => each.request === result.request)
          .map((each) => each.id),
      );
      await resolveChanges(client, "accept", (id) => own.has(id));
      expect(shownWithChanges(client)).toEqual([
        `Revenue rose. [-Costs fell. -]{+Margins held. +}Growth was ${MARK}; 9% in 2025.`,
      ]);
    });

    test("a reply that puts a plain number where the mark is is refused, and the mark stays", async () => {
      const { client, result } = await editing((passage) => passage.replace(words, "8.0%"));
      expect(result.kind).toBe("missing-number");
      expect(shownWithChanges(client)).toEqual([unchanged]);
    });

    test("a reply that leaves the mark out is refused too", async () => {
      const { client, result } = await editing((passage) => passage.replace(` ${words}`, ""));
      expect(result.kind).toBe("missing-number");
      expect(shownWithChanges(client)).toEqual([unchanged]);
    });
  },
);
