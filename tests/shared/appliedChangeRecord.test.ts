import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import {
  type AppliedChangeRecord,
  appliedChangeRecordOf,
  attachAppliedCheckpoint,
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
});
