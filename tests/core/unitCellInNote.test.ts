import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, expect, test } from "vitest";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { noteHealth } from "../../src/renderer/src/editor/healthCounts";
import { buildAgentShim } from "../helpers/agents";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content: [{ type: "text", text }],
});
const row = (type: "tableHeader" | "tableCell", ...cells: JSONContent[]): JSONContent => ({
  type: "tableRow",
  content: cells.map((cell) => ({
    type,
    attrs: { colspan: 1, rowspan: 1 },
    content: [cell],
  })),
});

// protects=a table cell that holds a unit alone is a sentence of the check in the window as in the core, so a mark it was given is counted, while "Unit: USD million" is no sentence in either (#5023); fails_when=the window drops the cell's mark, or counts the line that only gives the unit
test("a marked cell of a unit alone counts in the window as the check read it", async () => {
  const table: JSONContent = {
    type: "table",
    attrs: { id: randomUUID() },
    content: [
      row("tableHeader", paragraph("Item"), paragraph("Measured in")),
      row("tableCell", paragraph("Revenue"), paragraph("USD million")),
      row("tableCell", paragraph("Costs"), paragraph("Unit: USD million")),
    ],
  };
  const { pages, note, folderId, skipped } = await checkOnOwnAi(
    table,
    async (_agent, given) =>
      (given.sentences ?? []).map(({ n, text }) => ({
        n,
        verdict: text === "USD million" ? "not found" : "nothing to check",
      })),
    { "Report.md": "# Report\n\nRevenue is given in thousands of euros.\n" },
  );
  const asked = pages.flatMap(({ sentences }) => (sentences ?? []).map(({ text }) => text));
  expect(asked).toContain("USD million");
  expect(asked).not.toContain("Unit: USD million");
  const { claims, kept } = claimsOf(note, {
    footing: "not-yet-known",
    versions: null,
    folderId,
    scope: null,
  });
  const health = noteHealth(note, {
    claims,
    kept,
    skipped: new Set(skipped),
    citationCheck: () => "found",
  });
  const counted = (at: number) => note.resolve(at).parent.textContent;
  expect(health.unsupported.map(counted)).toEqual(["USD million"]);
  expect(health.checkable).toBe(1);
  expect(health.toCheck).toEqual([]);
});
