/**
 * The User typing in a Note while a streamed draft is drawn on it (#4392): each keystroke is
 * checked against the Blocks the draft touches, never by laying out the whole Note again.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  createStreamedDrafts,
  type DraftTargetResolver,
} from "../../src/core/agents/streamedDrafts";
import { BLOCK_ID_ATTRIBUTE, type NoteDraftEvent } from "../../src/core/api";
import { touchedBy } from "../../src/core/noteTouches";

const resolver = (): DraftTargetResolver => ({
  emptyNote: false,
  hasSelection: false,
  resolveAnchor: (paragraph) => {
    const n = /\d+/.exec(paragraph)?.[0];
    if (n === undefined) return null;
    return paragraph.includes("+")
      ? { kind: "after", blockId: `b${n}` }
      : { kind: "replace", blockId: `b${n}` };
  },
  modeFor: () => "apply",
});

function setup() {
  const events: NoteDraftEvent[] = [];
  const drafts = createStreamedDrafts((event) => events.push(event));
  let fullChecks = 0;
  const resolveTarget = () => {
    fullChecks += 1;
    return resolver();
  };
  const stream = (paragraph: string, textDelta: string, index = 0) =>
    drafts.applyDelta({
      conversationId: "c",
      callId: "call",
      mindId: "m",
      version: "v1",
      changes: [{ index, paragraph, textDelta }],
      resolveTarget,
    });
  const typed = (changed: string[], removed: string[] = []) =>
    drafts.noteChanged("m", { changed: new Set(changed), removed: new Set(removed) });
  return { drafts, events, stream, typed, fullChecks: () => fullChecks };
}

describe("a streamed draft while the User types in its Note (#4392)", () => {
  // protects=a burst of 20 keystrokes elsewhere in the Note while a draft is drawn makes no full check of the Note and keeps the draft (#4392); fails_when=each editor update lays out the whole Note again to check the draft
  it("makes no full check of the Note for a burst of 20 keystrokes elsewhere", () => {
    const { drafts, stream, typed, fullChecks } = setup();
    expect(stream("¶3", "New words.")).toBe(true);
    const before = fullChecks();
    for (let i = 0; i < 20; i += 1) typed(["b9"]);
    expect(fullChecks() - before).toBe(0);
    expect(drafts.snapshots()).toHaveLength(1);
  });

  // protects=a keystroke in the paragraph a draft rewrites, or removing the paragraph a draft adds after, clears the draft at once, and a later part aimed at a paragraph the User changed clears it too (#4392); fails_when=a draft stays drawn over or into the User's edit
  it.each([
    { name: "the paragraph it rewrites changed", first: "¶3", edit: [["b3"], []], later: null },
    { name: "the paragraph it adds after removed", first: "¶3+", edit: [[], ["b3"]], later: null },
    {
      name: "a later part aims at a changed paragraph",
      first: "¶3",
      edit: [["b5"], []],
      later: "¶5",
    },
  ])("clears the draft when $name", ({ first, edit, later }) => {
    const { drafts, events, stream, typed } = setup();
    stream(first, "New words.");
    typed(edit[0] ?? [], edit[1] ?? []);
    if (later) stream(later, "More words.", 1);
    expect(drafts.snapshots()).toEqual([]);
    expect(events.at(-1)?.kind).toBe("clear");
  });

  // protects=typing in the paragraph a draft adds after keeps the draft, as the add still lands after it (#4392); fails_when=any edit near a draft clears it
  it("keeps a draft whose anchor paragraph the User types in when it only adds after it", () => {
    const { drafts, stream, typed } = setup();
    stream("¶3+", "New words.");
    typed(["b3"]);
    expect(drafts.snapshots()).toHaveLength(1);
  });

  // protects=an opening marker line a program writes into a Tool's text is never drawn, whole or in pieces, and text that only begins like one is; fails_when=the User sees "<<note" while the words arrive
  it.each([
    { name: "the marker", pieces: ["<<no", "te ¶0+>>", "\nNew", " words."], drawn: "New words." },
    { name: "other words", pieces: ["<<", "no", " marker"], drawn: "<<no marker" },
  ])("draws only the words when the text opens with $name", ({ pieces, drawn }) => {
    const { drafts, events, stream } = setup();
    for (const piece of pieces) stream("¶3+", piece);
    expect(drafts.snapshots()[0]?.parts[0]?.text).toBe(drawn);
    const streamed = events.flatMap((event) => (event.kind === "delta" ? event.parts : []));
    expect(streamed.map((part) => part.textDelta ?? "").join("")).toBe(drawn);
  });

  // protects=#4864: with no name to replace (no showText), streaming a 100,000-character block appends each piece in O(delta) without rescanning the accumulated draft
  it("streams a 100,000-character block in linear time when no showText is set", () => {
    const events: NoteDraftEvent[] = [];
    const drafts = createStreamedDrafts((event) => events.push(event));
    const chunk = "0123456789";
    const start = performance.now();
    for (let i = 0; i < 10_000; i += 1) {
      drafts.applyDelta({
        conversationId: "c",
        callId: "big",
        mindId: "m",
        version: "v1",
        changes: [{ index: 0, ...(i === 0 ? { paragraph: "¶0+" } : {}), textDelta: chunk }],
        resolveTarget: resolver,
      });
    }
    const elapsedMs = performance.now() - start;
    const total = events
      .filter((event) => event.kind === "delta")
      .reduce(
        (sum, event) => sum + event.parts.reduce((s, p) => s + (p.textDelta?.length ?? 0), 0),
        0,
      );
    expect(total).toBe(100_000);
    expect(drafts.snapshots()[0]?.parts[0]?.text?.length).toBe(100_000);
    expect(elapsedMs).toBeLessThan(500);
  });
});

describe("the Blocks an editor change touches (#4392)", () => {
  const paragraphs = (doc: Y.Doc, ids: string[]) => {
    const blocks = doc.getXmlFragment("blocks");
    blocks.insert(
      0,
      ids.map((id) => {
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.setAttribute(BLOCK_ID_ATTRIBUTE, id);
        paragraph.insert(0, [new Y.XmlText(`Words of ${id}.`)]);
        return paragraph;
      }),
    );
    return blocks;
  };
  const editorChange = (server: Y.Doc, edit: (blocks: Y.XmlFragment) => void) => {
    const editor = new Y.Doc();
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));
    const before = Y.encodeStateVector(editor);
    edit(editor.getXmlFragment("blocks"));
    const update = Y.encodeStateAsUpdate(editor, before);
    return touchedBy(server, () => Y.applyUpdate(server, update));
  };
  const textOf = (blocks: Y.XmlFragment, at: number) => {
    const block = blocks.get(at);
    if (!(block instanceof Y.XmlElement)) throw new Error("No paragraph");
    const text = block.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("No text");
    return { block, text };
  };

  // protects=one keystroke names only the paragraph typed in, removing a paragraph names it as removed, and an element given a new id names its old one as removed, read from the change and not the Note (#4392); fails_when=a typed, removed or re-identified paragraph is missed, so a draft stays drawn over the User's edit
  it("names the paragraph typed in, a paragraph removed and an id the editor replaced", () => {
    const server = new Y.Doc();
    paragraphs(
      server,
      Array.from({ length: 1000 }, (_, i) => `p${i}`),
    );
    const typed = editorChange(server, (blocks) => textOf(blocks, 998).text.insert(3, "x"));
    expect([...typed.changed]).toEqual(["p998"]);
    expect([...typed.removed]).toEqual([]);
    const removed = editorChange(server, (blocks) => blocks.delete(5, 1));
    expect([...removed.removed]).toEqual(["p5"]);
    const renamed = editorChange(server, (blocks) =>
      textOf(blocks, 0).block.setAttribute(BLOCK_ID_ATTRIBUTE, "p0-new"),
    );
    expect([...renamed.removed]).toEqual(["p0"]);
  });
});
