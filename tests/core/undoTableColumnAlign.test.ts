import type { JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { MIND_PROPOSAL_REQUESTS_FIELD } from "../../src/core/api";
import { withProposalUndo } from "../../src/shared/proposalUndo";
import { optionsWith } from "../helpers/agentChanges";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { editMind, readMind, writeMind } from "../helpers/minds";

const NAMED = { citation: () => null, waiting: "", busy: "", yours: "" };

const makeCell = (text: string, header = false): JSONContent => ({
  type: header ? "tableHeader" : "tableCell",
  attrs: { colspan: 1, rowspan: 1 },
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
});

const rowsText = (client: MindClient): string[][] => {
  const table = (readMind(client).toJSON().content ?? []).find(
    (b: JSONContent) => b.type === "table",
  );
  return (table?.content ?? []).map((row: JSONContent) =>
    (row.content ?? []).map((cell: JSONContent) =>
      (cell.content ?? [])
        .flatMap((p: JSONContent) => (p.content ?? []).map((t: JSONContent) => t.text ?? ""))
        .join(" ")
        .trim(),
    ),
  );
};

describe("Undo/Redo restoring a removed column beside an untouched AI row", () => {
  test.each([0, 1] as const)(
    "inserts an empty cell at column %i on Undo and never deletes a cell on Redo",
    async (delCol) => {
      const core = startCore(await createTempDataFolder());
      try {
        const { id } = await core.createMind({ title: "Undo column align" });
        const client = await connectToMind(core, id);
        writeMind(client, [
          {
            type: "table",
            attrs: { id: crypto.randomUUID() },
            content: [
              { type: "tableRow", content: ["H0", "H1", "H2"].map((h) => makeCell(h, true)) },
              { type: "tableRow", content: ["U0", "U1", "U2"].map((c) => makeCell(c)) },
              { type: "tableRow", content: ["U3", "U4", "U5"].map((c) => makeCell(c)) },
            ],
          },
        ]);
        await client.settled();
        const undo = withProposalUndo(
          new Y.UndoManager(client.blocks, {
            trackedOrigins: new Set([null, "editor"]),
            captureTimeout: 0,
          }),
        );

        editMind(client, (blocks) =>
          blocks.map((b) =>
            b.type !== "table"
              ? b
              : {
                  ...b,
                  content: (b.content ?? []).map((row) => ({
                    ...row,
                    content: (row.content ?? []).filter((_, c) => c !== delCol),
                  })),
                },
          ),
        );
        await client.settled();

        const nextRows =
          delCol === 0
            ? [
                ["H1", "H2"],
                ["U1", "U2"],
                ["U4", "U5"],
                ["A6", "A7"],
              ]
            : [
                ["H0", "H2"],
                ["U0", "U2"],
                ["U3", "U5"],
                ["A6", "A7"],
              ];
        const md = [nextRows[0] ?? [], ["---", "---"], ...nextRows.slice(1)]
          .map((r) => `| ${r.join(" | ")} |`)
          .join("\n");
        const note = namedNote(client.blocks, NAMED);
        const [blockId] = [...note.tables.keys()];
        const at = note.paragraphs.findIndex((p) => p.blockId === blockId);
        const request = crypto.randomUUID();
        client.doc.transact(() => {
          proposeNamed(client.blocks, note, [{ kind: "rewrite", at, text: md }], {
            ...optionsWith(() => crypto.randomUUID()),
            request,
          });
          client.doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(request, {
            id: request,
            source: "outside-agent",
            agent: "Codex",
            pairingId: "test",
            createdAt: "2026-12-01T10:00:00.000Z",
          });
        }, "agent");
        await client.settled();

        undo.undo();
        await client.settled();
        expect(rowsText(client)).toEqual([
          ["H0", "H1", "H2"],
          ["U0", "U1", "U2"],
          ["U3", "U4", "U5"],
          delCol === 0 ? ["", "A6", "A7"] : ["A6", "", "A7"],
        ]);

        undo.redo();
        await client.settled();
        expect(rowsText(client)[3]).toEqual(delCol === 0 ? ["", "A6", "A7"] : ["A6", "", "A7"]);
      } finally {
        core.close();
      }
    },
  );
});
