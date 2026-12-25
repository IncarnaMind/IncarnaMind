import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "@tiptap/pm/model";
import { updateYFragment } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { patchBuild, VERSION } from "../../patches/yjs.mjs";
import { random } from "../helpers/random";

/*
 * patches/yjs.mjs, run at install, has an Undo take back or bring back all the words it stands for
 * (#5189), also once they are a copy an earlier Undo made and a later edit cut in two.
 */

const library = join(__dirname, "..", "..", "node_modules", "yjs");

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*", attrs: { id: { default: null } } },
    text: {},
  },
});

type Line = [id: string, text: string];

/** A Note of plain paragraphs, written as the editor's binding writes it, with its Undo. */
function note(lines: Line[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("content");
  const write = (next: Line[]) =>
    doc.transact(() => {
      const paragraphs = next.map(([id, text]) =>
        schema.node("paragraph", { id }, text ? [schema.text(text)] : []),
      );
      updateYFragment(doc, fragment, schema.node("doc", null, paragraphs), {
        mapping: new Map(),
        isOMark: new Map(),
      });
    }, "editor");
  write(lines);
  const undo = new Y.UndoManager(fragment, {
    trackedOrigins: new Set(["editor"]),
    captureTimeout: 0,
  });
  const read = (): Line[] =>
    fragment.toArray().map((each) => {
      const paragraph = each as Y.XmlElement;
      return [paragraph.getAttribute("id") ?? "", paragraph.toArray().join("")];
    });
  return { write, undo, read, texts: () => read().map(([, text]) => text) };
}

const OTHER: Line = ["b", "Harbour staff costs rose."];

describe("Undo of words an earlier Undo brought back", () => {
  // protects=a sentence written, its paragraph deleted and brought back, a figure in it corrected: Undo takes away all of it (#5189); fails_when=the rest of the sentence after the figure stays in the Note
  test("takes back the whole sentence, also once a later edit cut it in two", () => {
    const { write, undo, texts } = note([["a", "Costs rose."], OTHER]);
    write([["a", "Costs rose. The fund came to 56,708 under clause four."], OTHER]);
    write([OTHER]);
    undo.undo();
    write([["a", "Costs rose. The fund came to 60,554 under clause four."], OTHER]);
    undo.undo();
    expect(texts()[0]).toBe("Costs rose. The fund came to 56,708 under clause four.");
    undo.undo();
    expect(texts()).toEqual(["Costs rose.", OTHER[1]]);
  });

  // protects=words cut from a paragraph that was deleted and brought back since come back where they stood (#5189); fails_when=they land in the middle of other words
  test("brings words back where they stood", () => {
    const { write, undo, texts } = note([["a", "The north quay rose in March."], OTHER]);
    write([["a", "The north quay rose"], OTHER]);
    write([OTHER]);
    undo.undo();
    write([["a", "The quay rose"], OTHER]);
    undo.undo();
    undo.undo();
    undo.undo();
    expect(texts()).toEqual(["The north quay rose in March.", OTHER[1]]);
  });

  // protects=a word cut in two steps, its paragraph deleted after, comes back with its letters in order (#5192); fails_when=the letters of the first cut land before those of the second
  test("brings letters cut in two steps back in order", () => {
    const { write, undo, texts } = note([["a", "The quays rose."], OTHER]);
    write([["a", "The rose."], OTHER]);
    undo.undo();
    write([["a", "The qurose."], OTHER]);
    write([["a", "Therose."], OTHER]);
    write([OTHER]);
    undo.undo();
    undo.undo();
    undo.undo();
    expect(texts()).toEqual(["The quays rose.", OTHER[1]]);
  });

  // protects=Undo of everything gives the first text and Redo the last, whatever was written, cut, deleted and undone between (#5189); fails_when=words are left over, lost or out of place
  test("all the way back is the first text, and all the way forward the last", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { next, pick } = random(seed);
      const word = () =>
        Array.from({ length: 2 + Math.floor(next() * 5) }, () => pick([..."abcdefghij"])).join("");
      const line = (): Line => [String(next()), `${word()} ${word()} ${word()}`];
      const { write, undo, read, texts } = note([line(), line(), line()]);
      const first = texts();
      for (let step = 0; step < 25; step++) {
        const lines = read();
        const at = Math.floor(next() * lines.length);
        const [id = "", text = ""] = lines[at] ?? [];
        const from = Math.floor(next() * (text.length + 1));
        const act = pick(["write", "delete", "type", "cut", "undo", "undo", "redo"] as const);
        if (act === "undo") undo.undo();
        else if (act === "redo") undo.redo();
        else if (act === "write") write([...lines.slice(0, at), line(), ...lines.slice(at)]);
        else if (act === "delete") write(lines.length > 1 ? lines.toSpliced(at, 1) : lines);
        else {
          const rest = text.slice(act === "cut" ? from + 3 : from);
          const now = `${text.slice(0, from)}${act === "type" ? word() : ""}${rest}`;
          write(lines.with(at, [id, now]));
        }
      }
      const last = texts();
      const steps = undo.undoStack.length;
      while (undo.undoStack.length > 0) undo.undo();
      expect(texts(), `seed ${seed}, undone`).toEqual(first);
      for (let step = 0; step < steps; step++) undo.redo();
      expect(texts(), `seed ${seed}, done again`).toEqual(last);
    }
  });
});

describe("patchBuild", () => {
  const installed = readFileSync(join(library, "dist/yjs.mjs"), "utf8");

  test("stops at a build it doesn't know", () => {
    expect(() => patchBuild(installed.replace("redonePieces(transaction", "other("))).toThrow(
      /#5189/,
    );
  });

  test("is for the version installed", () => {
    const { version } = JSON.parse(readFileSync(join(library, "package.json"), "utf8"));
    expect(version).toBe(VERSION);
  });

  test.each(["dist/yjs.mjs", "dist/yjs.cjs"])("%s already has our code", (file) => {
    expect(
      patchBuild(readFileSync(join(library, file), "utf8")).status,
      "yjs isn't patched for #5189: install the packages again, which runs patches/yjs.mjs.",
    ).toBe("already");
  });
});
