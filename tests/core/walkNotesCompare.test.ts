import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  changedNoteIds,
  offscreenChangesNeedingSettle,
  settleOffscreenBeforeQuit,
} from "../../e2e/stress/walkNotes";
import type { Core } from "../../src/core";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { EDIT_TOUCH_INTERVAL_MS } from "../../src/core/minds";
import { createTempDataFolder, startCore } from "../helpers/core";

async function writeNoteWords(core: Core, mindId: string, text: string): Promise<void> {
  const { state } = await core.openMind(mindId);
  const doc = new Y.Doc();
  if (state.byteLength > 0) Y.applyUpdate(doc, state);
  const before = Y.encodeStateVector(doc);
  doc.transact(() => {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    if (blocks.length > 0) blocks.delete(0, blocks.length);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    blocks.insert(0, [paragraph]);
  });
  await core.applyMindUpdate(mindId, Y.encodeStateAsUpdate(doc, before));
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const raw = await crypto.subtle.digest("SHA-256", bytes.slice());
  return Array.from(new Uint8Array(raw), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readNoteWords(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  return blocks
    .toArray()
    .map((node) => (node instanceof Y.XmlElement ? node.toString().replace(/<[^>]+>/g, "") : ""))
    .join("\n");
}

describe("walk off-screen Note comparison", () => {
  it("detects a second off-screen edit within EDIT_TOUCH_INTERVAL_MS even when updatedAt does not move", async () => {
    const dataDir = await createTempDataFolder();
    let clockMs = Date.parse("2027-01-01T12:00:00.000Z");
    const core = startCore(dataDir, { now: () => new Date(clockMs) });

    const note = await core.createMind({ title: "Harbour report" });
    const other = await core.createMind({ title: "Untitled" });
    await writeNoteWords(
      core,
      note.id,
      "Suggested rewrite 11-3: revised berth order and repair schedule.",
    );
    clockMs += 1_000;
    await writeNoteWords(core, other.id, "The dredger returns on Monday");

    clockMs += 1_000;
    const undoText =
      "The north quay needs new lights before winter and the board asked for a repair schedule.";
    await writeNoteWords(core, note.id, undoText);
    const afterUndoMeta = (await core.listMinds()).find((each) => each.id === note.id);
    const afterUndoSnap = (await core.readMindContents([note.id]))[0];
    if (!afterUndoMeta || !afterUndoSnap) throw new Error("Expected initial Note snapshot");

    const knownDigests = new Map<string, string>([[note.id, await sha256Hex(afterUndoSnap.state)]]);

    clockMs += 300;
    expect(300).toBeLessThan(EDIT_TOUCH_INTERVAL_MS);
    const redoText = "Suggested rewrite 11-3: revised berth order and repair schedule.";
    await writeNoteWords(core, note.id, redoText);

    const afterRedoMeta = (await core.listMinds()).find((each) => each.id === note.id);
    expect(afterRedoMeta?.updatedAt).toBe(afterUndoMeta.updatedAt);

    const afterRedoSnap = (await core.readMindContents([note.id]))[0];
    if (!afterRedoSnap) throw new Error("Expected post-redo Note snapshot");
    const redoDigest = await sha256Hex(afterRedoSnap.state);
    expect(changedNoteIds([[note.id, redoDigest]], knownDigests)).toEqual([note.id]);
    expect(readNoteWords(afterRedoSnap.state)).toBe(redoText);

    knownDigests.set(note.id, redoDigest);
    expect(changedNoteIds([[note.id, redoDigest]], knownDigests)).toEqual([]);
  });

  it("settles unexpected off-screen changes before quit instead of blaming the restart", () => {
    const words = new Map<string, string>([
      ["shown", "on screen words"],
      ["added", "Meeting started."],
      ["changed", "The north quay needs new lights before winter."],
    ]);
    const stored = {
      shown: "different on screen",
      added: "Meeting started. Action items follow.",
      changed: "Suggested rewrite 11-3: revised berth order.",
    };
    const shownIds = new Set(["shown"]);

    expect(offscreenChangesNeedingSettle(stored, shownIds, words)).toEqual(["changed"]);

    const mismatches = settleOffscreenBeforeQuit({
      stored,
      shownIds,
      words,
      settling: false,
      stoodStill: false,
    });

    expect(mismatches).toEqual([
      {
        mindId: "changed",
        kept: "The north quay needs new lights before winter.",
        said: "Suggested rewrite 11-3: revised berth order.",
      },
    ]);
    expect(words.get("changed")).toBe("Suggested rewrite 11-3: revised berth order.");
    expect(words.get("added")).toBe("Meeting started. Action items follow.");
    expect(words.get("shown")).toBe("on screen words");
  });

  it("accepts in-flight settling only once stored words stand still, and still flags a wiped Note", () => {
    const stillMoving = new Map<string, string>([["n1", "old text before hurried redo"]]);
    expect(
      settleOffscreenBeforeQuit({
        stored: { n1: "new text after hurried redo" },
        shownIds: new Set(),
        words: stillMoving,
        settling: true,
        stoodStill: false,
      }),
    ).toEqual([
      {
        mindId: "n1",
        kept: "old text before hurried redo",
        said: "new text after hurried redo",
      },
    ]);

    const settled = new Map<string, string>([
      ["n1", "old text before hurried redo"],
      ["wiped", "The north quay needs new lights before winter."],
    ]);
    expect(
      settleOffscreenBeforeQuit({
        stored: { n1: "new text after hurried redo", wiped: "" },
        shownIds: new Set(),
        words: settled,
        settling: true,
        stoodStill: true,
      }),
    ).toEqual([
      {
        mindId: "wiped",
        kept: "The north quay needs new lights before winter.",
        said: "",
      },
    ]);
    expect(settled.get("n1")).toBe("new text after hurried redo");
    expect(settled.get("wiped")).toBe("");
  });
});
