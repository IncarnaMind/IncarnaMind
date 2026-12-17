import { getSchema, type JSONContent } from "@tiptap/core";
import { describe, expect, test } from "vitest";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { nothingWritten, startersFor } from "../../src/renderer/src/noteStarters";
import { en } from "../../src/shared/i18n/en";

const schema = getSchema(noteExtensions());
const doc = (...content: JSONContent[]) => schema.nodeFromJSON({ type: "doc", content });
const title = (text: string): JSONContent => ({
  type: "heading",
  attrs: { level: 1 },
  ...(text && { content: [{ type: "text", text }] }),
});
const line = (text = ""): JSONContent => ({
  type: "paragraph",
  ...(text && { content: [{ type: "text", text }] }),
});
const words = (read: Parameters<typeof startersFor>[0]) => startersFor(read).map((key) => en[key]);

describe("what an empty Note offers to ask", () => {
  test.each([
    ["nothing it can read", { kind: "documents", count: 0 }, []],
    [
      "one Document",
      { kind: "documents", count: 1 },
      ["Summarize this Document", "What are the key numbers and dates?"],
    ],
    [
      "several Documents",
      { kind: "documents", count: 3 },
      ["Summarize these Documents", "What do these Documents disagree on?"],
    ],
    [
      "20 Documents",
      { kind: "documents", count: 20 },
      ["Summarize these Documents", "What do these Documents disagree on?"],
    ],
    ["21 Documents", { kind: "documents", count: 21 }, ["What are these Documents about?"]],
    [
      "its meeting's Transcript",
      { kind: "transcript", writeNotesShown: false },
      ["Write notes from this meeting"],
    ],
    [
      "its meeting's Transcript, with Write notes on screen",
      { kind: "transcript", writeNotesShown: true },
      [],
    ],
  ] as const)("%s", (_case, read, expected) => {
    expect(words(read)).toEqual(expected);
  });
});

describe("a Note with nothing written", () => {
  test.each([
    ["one empty line", doc(line()), true],
    ["an empty title", doc(title("")), true],
    ["its title and an empty line", doc(title("Ship calls"), line()), true],
    ["a word under its title", doc(title("Ship calls"), line("H")), false],
    ["a word on its first line", doc(line("H")), false],
  ])("%s", (_case, note, expected) => {
    expect(nothingWritten(note)).toBe(expected);
  });
});
