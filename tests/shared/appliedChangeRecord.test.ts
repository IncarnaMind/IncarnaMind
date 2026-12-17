import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import {
  diffFragmentSnapshots,
  MAX_REVERT_BYTES,
  snapshotFragment,
} from "../../src/shared/appliedBlockRevert";
import {
  type AppliedChangeRecord,
  appliedChangeRecordOf,
  attachAppliedCheckpoint,
  MAX_APPLIED_BLOCK_IDS,
  writeAppliedChangeRecord,
} from "../../src/shared/appliedChangeRecord";

const SAMPLE: AppliedChangeRecord = {
  id: "req-1",
  agent: "Claude Code",
  appliedAt: "2026-10-05T14:20:00.000Z",
  blockIds: ["b1", "b2"],
  changed: 1,
  added: 1,
  tables: 0,
  namedStart: "¶1",
  namedAdded: false,
  removedText: "old words",
  addedText: "new words",
  checkpointId: null,
};

describe("Persisted applied-change record", () => {
  test("writes, reads, attaches a checkpoint, syncs across Yjs updates, and clears", () => {
    const doc = new Y.Doc();
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    expect(appliedChangeRecordOf(doc)).toBeNull();

    writeAppliedChangeRecord(settings, SAMPLE);
    expect(appliedChangeRecordOf(doc)).toEqual(SAMPLE);

    attachAppliedCheckpoint(doc, "req-1", "cp-42");
    expect(appliedChangeRecordOf(doc)?.checkpointId).toBe("cp-42");

    attachAppliedCheckpoint(doc, "req-other", "cp-99");
    expect(appliedChangeRecordOf(doc)?.checkpointId).toBe("cp-42");

    // Reopening the Note from persisted Yjs bytes preserves the applied-change record.
    const reloaded = new Y.Doc();
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(doc));
    expect(appliedChangeRecordOf(reloaded)).toEqual({ ...SAMPLE, checkpointId: "cp-42" });

    writeAppliedChangeRecord(reloaded.getMap<unknown>(MIND_SETTINGS_FIELD), null);
    expect(appliedChangeRecordOf(reloaded)).toBeNull();
  });

  test("ignores malformed values in the settings map", () => {
    const doc = new Y.Doc();
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    settings.set("appliedChange", "not-an-object");
    expect(appliedChangeRecordOf(doc)).toBeNull();

    settings.set("appliedChange", { id: "", appliedAt: "2026-10-05T14:20:00.000Z" });
    expect(appliedChangeRecordOf(doc)).toBeNull();

    settings.set("appliedChange", { id: "req-2", appliedAt: "" });
    expect(appliedChangeRecordOf(doc)).toBeNull();
  });

  test("keeps no Undo for a change over the cap of Block ids, and only the first ids (#4200)", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "b0");
    p.insert(0, [new Y.XmlText("Tides rise twice each day.")]);
    blocks.insert(0, [p]);
    const before = snapshotFragment(blocks);
    (p.get(0) as Y.XmlText).insert(0, "High ");
    const revert = diffFragmentSnapshots(before, snapshotFragment(blocks));
    expect(revert).toHaveLength(1);
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    const ids = (count: number) => Array.from({ length: count }, (_, i) => `b${i}`);

    writeAppliedChangeRecord(settings, { ...SAMPLE, blockIds: ids(MAX_APPLIED_BLOCK_IDS), revert });
    expect(appliedChangeRecordOf(doc)?.revert).toEqual(revert);

    writeAppliedChangeRecord(settings, {
      ...SAMPLE,
      blockIds: ids(MAX_APPLIED_BLOCK_IDS + 1),
      revert,
    });
    const kept = appliedChangeRecordOf(doc);
    expect(kept?.blockIds).toEqual(ids(MAX_APPLIED_BLOCK_IDS));
    expect(kept?.revert).toBeUndefined();
  });

  test("caps the Undo kept by UTF-8 bytes, so Chinese text counts three to a character (#4200)", () => {
    const revertOf = (text: string) => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const p = new Y.XmlElement("paragraph");
      p.setAttribute(BLOCK_ID_ATTRIBUTE, "b1");
      p.insert(0, [new Y.XmlText(text)]);
      blocks.insert(0, [p]);
      const before = snapshotFragment(blocks);
      (p.get(0) as Y.XmlText).insert(0, "+");
      return diffFragmentSnapshots(before, snapshotFragment(blocks));
    };
    // A third of the cap in characters: under it as UTF-16, over it as UTF-8.
    const length = Math.ceil(MAX_REVERT_BYTES / 3) + 10;
    expect(revertOf("潮".repeat(length))).toBeUndefined();
    expect(revertOf("t".repeat(length))).toHaveLength(1);
  });
});
