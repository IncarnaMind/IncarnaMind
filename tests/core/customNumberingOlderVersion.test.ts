import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import {
  CONTENT_SCHEMA_VERSION,
  CONTENT_SCHEMA_VERSION_KEY,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  MindReadOnlyError,
} from "../../src/core";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { CUSTOM_NUMBERING_ATTRIBUTE } from "../../src/shared/customNumbering";
import { createTempDataFolder, startCore } from "../helpers/core";

const real = vi.hoisted(() => ({ version: 0 }));

vi.mock("../../src/core/api", async (importOriginal) => {
  const actual = await importOriginal<{ CONTENT_SCHEMA_VERSION: number }>();
  real.version = actual.CONTENT_SCHEMA_VERSION;
  return { ...actual, CONTENT_SCHEMA_VERSION: actual.CONTENT_SCHEMA_VERSION - 1 };
});

const customList: NodeJSON = {
  type: "orderedList",
  attrs: {
    id: "list-1",
    start: 1,
    [CUSTOM_NUMBERING_ATTRIBUTE]: {
      levels: [
        { format: "chineseCountingThousand", text: "第%1条" },
        { format: "chineseCountingThousand", text: "第%1条（%2）" },
      ],
    },
  },
  content: [
    {
      type: "listItem",
      content: [
        { type: "paragraph", attrs: { id: "p-1" }, content: [{ type: "text", text: "总则" }] },
      ],
    },
  ],
};

describe("a version from before custom Word list numbering (#1037)", () => {
  // protects=a build one content schema older opens a Note carrying customNumbering read-only so its editor can't strip customNumbering on save; fails_when=the schema version wasn't bumped or the older build opens it writable.
  test("opens a custom-numbered Note read-only and refuses writes that strip customNumbering", async () => {
    expect(CONTENT_SCHEMA_VERSION).toBe(real.version - 1);
    const doc = new Y.Doc();
    doc.getXmlFragment(MIND_CONTENT_FIELD).push([createElement(customList)]);
    doc.getMap(MIND_SETTINGS_FIELD).set(CONTENT_SCHEMA_VERSION_KEY, real.version);

    const core = startCore(await createTempDataFolder());
    const mind = await core.createMind({ title: "合同" });
    await core.applyMindUpdate(mind.id, Y.encodeStateAsUpdate(doc));

    const opened = await core.openMind(mind.id);
    expect(opened.access).toBe("read-only");

    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, opened.state);
    const sent: Uint8Array[] = [];
    theirs.on("update", (update: Uint8Array) => sent.push(update));
    theirs.transact(() => {
      const list = theirs.getXmlFragment(MIND_CONTENT_FIELD).get(0) as Y.XmlElement;
      list.removeAttribute(CUSTOM_NUMBERING_ATTRIBUTE);
    });
    await expect(core.applyMindUpdate(mind.id, sent[0] as Uint8Array)).rejects.toThrow(
      MindReadOnlyError,
    );
    core.close();
  });
});
