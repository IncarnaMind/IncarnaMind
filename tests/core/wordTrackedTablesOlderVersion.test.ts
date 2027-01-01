import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
  PROPOSAL_ATTRIBUTE,
  WORD_CHANGE_ID,
} from "../../src/core";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { recordedTarget } from "../../src/shared/proposals";
import { createTempDataFolder, startCore } from "../helpers/core";

/*
 * The version before single-cell Word tracked table changes (#5192): a build
 * one content schema older interprets a single-cell Word proposal as a
 * full-column change and must open the Note read-only.
 */
const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: actual.CONTENT_SCHEMA_VERSION - 1 };
});

const singleCellTable: NodeJSON = {
  type: "table",
  attrs: { id: "tbl-1" },
  content: [
    {
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
        },
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "100" }] }],
        },
      ],
    },
    {
      type: "tableRow",
      content: [
        {
          type: "tableCell",
          content: [{ type: "paragraph", content: [{ type: "text", text: "B" }] }],
        },
        {
          type: "tableCell",
          attrs: {
            [PROPOSAL_ATTRIBUTE]: {
              id: `${WORD_CHANGE_ID}w:cellDel#0`,
              request: `${WORD_CHANGE_ID}w:cellDel#0`,
              target: recordedTarget("200"),
              kind: "delete",
            },
          },
          content: [{ type: "paragraph", content: [{ type: "text", text: "200" }] }],
        },
      ],
    },
  ],
};

describe("a version from before single-cell Word tracked table changes", () => {
  test("opens a Note with a single-cell Word proposal read-only and refuses writes", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(real.version - 1);
    const doc = new Y.Doc();
    doc.getXmlFragment(MIND_CONTENT_FIELD).push([createElement(singleCellTable)]);
    doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, real.version);

    const core = startCore(await createTempDataFolder());
    try {
      const mind = await core.createMind({ title: "Table change" });
      await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(doc));

      const opened = await core.openMind(mind.id);
      expect(opened.access).toBe("read-only");

      const theirs = new Y.Doc();
      Y.applyUpdate(theirs, opened.state);
      const sent: Uint8Array[] = [];
      theirs.on("update", (update: Uint8Array) => sent.push(update));
      theirs.transact(() => {
        const tbl = theirs.getXmlFragment(MIND_CONTENT_FIELD).get(0) as Y.XmlElement;
        const row = tbl.get(1) as Y.XmlElement;
        const cell = row.get(1) as Y.XmlElement;
        cell.removeAttribute(PROPOSAL_ATTRIBUTE);
      });
      await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
        MindReadOnlyError,
      );
    } finally {
      core.close();
    }
  });
});
