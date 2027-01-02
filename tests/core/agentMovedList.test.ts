import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type NamedChange, namedNote, proposeNamed } from "../../src/core/agents/proposals";
import { createElement, type NodeJSON, nodeOf } from "../../src/core/answers/blocks";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { decideProposals } from "../../src/shared/proposals";
import { optionsWith } from "../helpers/agentChanges";

let ids = 0;
const nextId = () => `ml-${++ids}`;
const words = (text: string): NodeJSON => ({
  type: "paragraph",
  attrs: { id: nextId() },
  content: [{ type: "text", text }],
});
const bulletItem = (text: string, ...held: NodeJSON[]): NodeJSON => ({
  type: "listItem",
  content: [words(text), ...held],
});
const bullets = (...items: NodeJSON[]): NodeJSON => ({ type: "bulletList", content: items });
const ordered = (...items: NodeJSON[]): NodeJSON => ({
  type: "orderedList",
  attrs: { start: 1 },
  content: items,
});
const task = (text: string, checked = false, ...held: NodeJSON[]): NodeJSON => ({
  type: "taskItem",
  attrs: { checked },
  content: [words(text), ...held],
});
const tasks = (...items: NodeJSON[]): NodeJSON => ({ type: "taskList", content: items });

function noteOf(...nodes: NodeJSON[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  blocks.insert(0, nodes.map(createElement));
  return { doc, blocks };
}

const read = (blocks: Y.XmlFragment) =>
  namedNote(blocks, { citation: () => null, waiting: "", busy: "" });

function shape(blocks: Y.XmlFragment): string[] {
  const text = (node: NodeJSON): string =>
    `${node.text ?? ""}${(node.content ?? []).map(text).join("")}`;
  const visit = (node: NodeJSON, indent: string, listKind?: string): string[] => {
    if (node.type === "bulletList" || node.type === "orderedList" || node.type === "taskList") {
      return (node.content ?? []).flatMap((each) => visit(each, indent, node.type));
    }
    if (node.type === "listItem" || node.type === "taskItem") {
      const [first, ...held] = node.content ?? [];
      const prefix =
        node.type === "taskItem"
          ? node.attrs?.checked === true
            ? "[x] "
            : "[ ] "
          : listKind === "orderedList"
            ? "1. "
            : "- ";
      return [
        `${indent}${prefix}${first ? text(first) : ""}`,
        ...held.flatMap((each) => visit(each, `${indent}  `)),
      ];
    }
    return [`${indent}${text(node)}`];
  };
  return blocks
    .toArray()
    .flatMap((each) => (each instanceof Y.XmlElement ? visit(nodeOf(each), "") : []));
}

function apply(
  note: ReturnType<typeof noteOf>,
  changes: readonly NamedChange[],
  outcome: "accept" | "reject" = "accept",
) {
  note.doc.transact(() =>
    proposeNamed(note.blocks, read(note.blocks), changes, optionsWith(nextId)),
  );
  note.doc.transact(() => decideProposals(note.blocks, () => true, outcome));
  return shape(note.blocks);
}

describe("moving a nested list keeps nesting and checklist ticks", () => {
  it("keeps 2-level and 3-level bullet nesting when moved from read_mind lines", () => {
    const make = () =>
      noteOf(
        words("Intro"),
        bullets(
          bulletItem(
            "Parent A",
            bullets(
              bulletItem("Child A1", bullets(bulletItem("Leaf A1a"))),
              bulletItem("Child A2"),
            ),
          ),
          bulletItem("Parent B"),
        ),
        words("Outro"),
      );

    const moved = apply(make(), [
      { kind: "remove", at: 1 },
      { kind: "remove", at: 2 },
      { kind: "remove", at: 3 },
      { kind: "remove", at: 4 },
      { kind: "remove", at: 5 },
      {
        kind: "add",
        after: 6,
        text: "- Parent A\n- Child A1\n- Leaf A1a\n- Child A2\n- Parent B",
      },
    ]);
    expect(moved).toEqual([
      "Intro",
      "Outro",
      "- Parent A",
      "  - Child A1",
      "    - Leaf A1a",
      "  - Child A2",
      "- Parent B",
    ]);

    const rejected = apply(
      make(),
      [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        { kind: "remove", at: 5 },
        {
          kind: "add",
          after: 6,
          text: "- Parent A\n- Child A1\n- Leaf A1a\n- Child A2\n- Parent B",
        },
      ],
      "reject",
    );
    expect(rejected).toEqual([
      "Intro",
      "- Parent A",
      "  - Child A1",
      "    - Leaf A1a",
      "  - Child A2",
      "- Parent B",
      "Outro",
    ]);
  });

  it("keeps nested checklist nesting and ticks whether boxes are echoed or omitted", () => {
    const make = () =>
      noteOf(
        words("Intro"),
        tasks(
          task("Book venue", true, tasks(task("Confirm projector", true), task("Order coffee"))),
          task("Send invites"),
        ),
        words("Outro"),
      );

    // Flat lines with boxes as read_mind shows them
    expect(
      apply(make(), [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        {
          kind: "add",
          after: 5,
          text: "- [x] Book venue\n- [x] Confirm projector\n- [ ] Order coffee\n- [ ] Send invites",
        },
      ]),
    ).toEqual([
      "Intro",
      "Outro",
      "[x] Book venue",
      "  [x] Confirm projector",
      "  [ ] Order coffee",
      "[ ] Send invites",
    ]);

    // Plain bullets (boxes dropped by model) still keep checklist and ticks
    expect(
      apply(make(), [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        {
          kind: "add",
          after: 5,
          text: "- Book venue\n- Confirm projector\n- Order coffee\n- Send invites",
        },
      ]),
    ).toEqual([
      "Intro",
      "Outro",
      "[x] Book venue",
      "  [x] Confirm projector",
      "  [ ] Order coffee",
      "[ ] Send invites",
    ]);

    // Already indented in Markdown does not double-nest
    expect(
      apply(make(), [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        {
          kind: "add",
          after: 5,
          text: "- [x] Book venue\n  - [x] Confirm projector\n  - [ ] Order coffee\n- [ ] Send invites",
        },
      ]),
    ).toEqual([
      "Intro",
      "Outro",
      "[x] Book venue",
      "  [x] Confirm projector",
      "  [ ] Order coffee",
      "[ ] Send invites",
    ]);

    // Explicit untick while moving is respected
    expect(
      apply(make(), [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        {
          kind: "add",
          after: 5,
          text: "- [ ] Book venue\n- [x] Confirm projector\n- [ ] Order coffee\n- [ ] Send invites",
        },
      ]),
    ).toEqual([
      "Intro",
      "Outro",
      "[ ] Book venue",
      "  [x] Confirm projector",
      "  [ ] Order coffee",
      "[ ] Send invites",
    ]);
  });

  it("keeps mixed nested list kinds (bullet with nested checklist, ordered with nested bullets)", () => {
    const note = noteOf(
      words("Intro"),
      bullets(
        bulletItem("Phase one", tasks(task("Audit figures", true), task("File report"))),
        bulletItem("Phase two"),
      ),
      ordered(bulletItem("First step", bullets(bulletItem("Detail A")))),
      words("Outro"),
    );

    expect(
      apply(note, [
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "remove", at: 3 },
        { kind: "remove", at: 4 },
        { kind: "remove", at: 5 },
        { kind: "remove", at: 6 },
        {
          kind: "add",
          after: 7,
          text: "- Phase one\n- [x] Audit figures\n- [ ] File report\n- Phase two\n\n1. First step\n- Detail A",
        },
      ]),
    ).toEqual([
      "Intro",
      "Outro",
      "- Phase one",
      "  [x] Audit figures",
      "  [ ] File report",
      "- Phase two",
      "1. First step",
      "  - Detail A",
    ]);
  });
});
