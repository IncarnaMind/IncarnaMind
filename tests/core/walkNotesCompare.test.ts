import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  digestStoredState,
  findChangedNoteStates,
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

    const knownDigests = new Map<string, string>([
      [note.id, await digestStoredState(afterUndoSnap.state)],
    ]);

    clockMs += 300;
    expect(300).toBeLessThan(EDIT_TOUCH_INTERVAL_MS);
    const redoText = "Suggested rewrite 11-3: revised berth order and repair schedule.";
    await writeNoteWords(core, note.id, redoText);

    const afterRedoMeta = (await core.listMinds()).find((each) => each.id === note.id);
    expect(afterRedoMeta?.updatedAt).toBe(afterUndoMeta.updatedAt);

    const afterRedoSnaps = await core.readMindContents([note.id]);
    const changed = await findChangedNoteStates(afterRedoSnaps, knownDigests);
    expect(changed).toHaveLength(1);
    const first = changed[0];
    if (!first) throw new Error("Expected stored Note change");
    expect(first.mindId).toBe(note.id);
    expect(readNoteWords(first.state)).toBe(redoText);

    knownDigests.set(note.id, first.digest);
    expect(await findChangedNoteStates(afterRedoSnaps, knownDigests)).toHaveLength(0);
  });

  it("settles unexpected off-screen changes before quit instead of blaming the restart", () => {
    const words = new Map<string, string>([
      ["shown", "on screen words"],
      ["added", "Meeting started."],
      ["changed", "The north quay needs new lights before winter."],
    ]);
    const mismatches = settleOffscreenBeforeQuit({
      stored: {
        shown: "different on screen",
        added: "Meeting started. Action items follow.",
        changed: "Suggested rewrite 11-3: revised berth order.",
      },
      shownIds: new Set(["shown"]),
      words,
      settling: false,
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

  it("accepts in-flight settling right before quit without flagging a pre-quit fault", () => {
    const words = new Map<string, string>([["n1", "old text before hurried redo"]]);
    const mismatches = settleOffscreenBeforeQuit({
      stored: { n1: "new text after hurried redo" },
      shownIds: new Set(),
      words,
      settling: true,
    });

    expect(mismatches).toEqual([]);
    expect(words.get("n1")).toBe("new text after hurried redo");
  });
});
