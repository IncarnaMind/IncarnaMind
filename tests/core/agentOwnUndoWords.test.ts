import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createOwnChanges } from "../../src/core/agents/ownChanges";
import { createElement } from "../../src/core/answers/blocks";
import { MIND_CONTENT_FIELD } from "../../src/core/api";

function element(name: string, children: (Y.XmlElement | Y.XmlText)[]): Y.XmlElement {
  const node = new Y.XmlElement(name);
  node.insert(0, children);
  return node;
}

function block(name: string, text: string): Y.XmlElement {
  return element(name, [new Y.XmlText(text)]);
}

describe("Undo of an agent's added Blocks", () => {
  test("Undo restores an attribute the agent changed on an existing Block", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const heading = block("heading", "Existing");
    heading.setAttribute("id", "original");
    blocks.push([heading]);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    changes.access.editOwnMind("note", () => heading.setAttribute("id", "agent"));
    expect(changes.undo("step")).toBe("done");
    expect(heading.getAttribute("id")).toBe("original");
    expect(changes.redo("step")).toBe("done");
    expect(heading.getAttribute("id")).toBe("agent");
    doc.destroy();
  });
  test("keeps the span and Block id of an added merged cell with the User's words", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    const table = createElement({
      type: "table",
      attrs: { id: "table" },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              attrs: { colspan: 2, rowspan: 1 },
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "cell-paragraph" },
                  content: [{ type: "text", text: "Draft" }],
                },
              ],
            },
          ],
        },
      ],
    });
    changes.access.editOwnMind("note", (note) => note.push([table]));
    const row = table.get(0);
    const cell = row instanceof Y.XmlElement ? row.get(0) : null;
    const paragraph = cell instanceof Y.XmlElement ? cell.get(0) : null;
    const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
    if (
      !(
        cell instanceof Y.XmlElement &&
        paragraph instanceof Y.XmlElement &&
        text instanceof Y.XmlText
      )
    )
      throw new Error("No merged cell.");
    text.insert(text.length, " User words");
    for (const action of ["undo", "redo", "undo"] as const) {
      expect(action === "undo" ? changes.undo("step") : changes.redo("step")).toBe("done");
      expect(cell.getAttribute("colspan")).toBe(2);
      expect(cell.getAttribute("rowspan")).toBe(1);
      expect(paragraph.getAttribute("id")).toBe("cell-paragraph");
      expect(cell.toString()).toContain("User words");
    }
    doc.destroy();
  });
  // protects=typing in the middle of an added paragraph stays at that position after Redo; fails_when=Undo loses or moves the User's words.
  test("keeps words typed in the middle through Undo and Redo", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    const text = new Y.XmlText("Draft");
    changes.access.editOwnMind("note", (note) => note.push([element("paragraph", [text])]));
    text.insert(2, " User words ");
    expect(changes.undo("step")).toBe("done");
    expect(blocks.toString()).toContain(" User words ");
    expect(changes.redo("step")).toBe("done");
    expect(blocks.toString()).toContain("Dr User words aft");
    doc.destroy();
  });

  // protects=an added Block with no later typing still goes on Undo and returns on Redo; fails_when=the filter keeps the agent's own text.
  test("removes an added Block with none of the User's words", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    changes.access.editOwnMind("note", (note) => note.push([block("paragraph", "Draft")]));
    expect(changes.undo("step")).toBe("done");
    expect(blocks.length).toBe(0);
    expect(changes.redo("step")).toBe("done");
    expect(blocks.toString()).toContain("Draft");
    doc.destroy();
  });

  // protects=words typed into a later cell stay in that column with the other cells of its row; fails_when=Undo shifts the words into a different cell or leaves empty rows.
  test("keeps the column of a table cell with the User's words", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    const cell = (text: string) => element("tableCell", [block("paragraph", text)]);
    const text = new Y.XmlText("Draft B");
    const table = element("table", [
      element("tableRow", [cell("Draft A"), element("tableCell", [element("paragraph", [text])])]),
      element("tableRow", [cell("Other A"), cell("Other B")]),
    ]);
    changes.access.editOwnMind("note", (note) => note.push([table]));
    text.insert(text.length, " User words");
    expect(changes.undo("step")).toBe("done");
    expect(table.length).toBe(1);
    const row = table.get(0);
    expect(row).toBeInstanceOf(Y.XmlElement);
    if (!(row instanceof Y.XmlElement)) throw new Error("No row.");
    expect(row.length).toBe(2);
    expect(row.get(0)?.toString()).not.toContain("User words");
    expect(row.get(1)?.toString()).toContain("User words");
    expect(changes.redo("step")).toBe("done");
    expect(blocks.toString()).toContain("Draft B User words");
    expect(changes.undo("step")).toBe("done");
    expect(table.length).toBe(1);
    expect(row.length).toBe(2);
    expect(row.get(1)?.toString()).toContain("User words");
    doc.destroy();
  });

  test("Undo removes an untouched cell added to an existing row", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const row = element("tableRow", [element("tableCell", [block("paragraph", "Existing")])]);
    blocks.push([element("table", [row])]);
    const changes = createOwnChanges(
      {
        read: (_id, look) => look(blocks),
        edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
        isLoaded: () => true,
        requireWritable: () => {},
      },
      () => "step",
    );
    changes.access.editOwnMind("note", () =>
      row.push([element("tableCell", [block("paragraph", "Draft")])]),
    );
    expect(changes.undo("step")).toBe("done");
    expect(row.length).toBe(1);
    expect(row.toString()).toContain("Existing");
    doc.destroy();
  });

  // protects=typing in an added paragraph, heading, list or table survives Undo and Redo without leaving empty items; fails_when=Undo deletes a container holding the User's words or leaves emptied siblings behind.
  test.each(["paragraph", "heading", "list", "table"])(
    "keeps the User's words in a %s, without empty surrounding items, through Undo and Redo",
    (kind) => {
      const doc = new Y.Doc();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      const changes = createOwnChanges(
        {
          read: (_id, look) => look(blocks),
          edit: (_id, change, origin) => doc.transact(() => change(blocks), origin),
          isLoaded: () => true,
          requireWritable: () => {},
        },
        () => "step",
      );
      let added: Y.XmlElement;
      if (kind === "list") {
        added = element("bulletList", [
          element("listItem", [block("paragraph", "Draft")]),
          element("listItem", [block("paragraph", "Remove me")]),
        ]);
      } else if (kind === "table") {
        added = element("table", [
          element("tableRow", [element("tableCell", [block("paragraph", "Draft")])]),
          element("tableRow", [element("tableCell", [block("paragraph", "Remove me")])]),
        ]);
      } else {
        added = block(kind, "Draft");
      }
      const result = changes.access.editOwnMind("note", (note) => note.push([added]));
      expect(result.step).toBe("step");
      let typed: Y.XmlElement | Y.XmlText = added;
      while (typed instanceof Y.XmlElement) {
        const child = typed.get(0);
        if (!(child instanceof Y.XmlElement || child instanceof Y.XmlText))
          throw new Error("No text.");
        typed = child;
      }
      typed.insert(typed.length, " User words");
      expect(changes.undo("step")).toBe("done");
      expect(blocks.toString()).toContain(" User words");
      expect(blocks.toString()).not.toContain("Draft");
      expect(blocks.toString()).not.toContain("Remove me");
      if (kind === "list") expect(added.length).toBe(1);
      if (kind === "table") expect(added.length).toBe(1);
      expect(changes.redo("step")).toBe("done");
      expect(blocks.toString()).toContain("Draft");
      expect(blocks.toString()).toContain(" User words");
      doc.destroy();
    },
  );
});
