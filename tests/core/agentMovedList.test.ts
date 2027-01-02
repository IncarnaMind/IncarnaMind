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

    // Flat lines with boxes as read_mind shows them keep nesting and ticks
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

    // Plain bullets written for a former nested checklist change it to bullets while keeping nesting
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
      "- Book venue",
      "  - Confirm projector",
      "  - Order coffee",
      "- Send invites",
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

  it("honours list kind conversions via remove+add and rewrite-first+remove-rest", () => {
    const rm = (...at: number[]): NamedChange[] => at.map((n) => ({ kind: "remove", at: n }));
    const five = () =>
      noteOf(
        words("Shopping"),
        bullets(bulletItem("Buy milk"), bulletItem("Call Anna"), bulletItem("Send the lease")),
        words("Outro"),
      );
    const num = () =>
      noteOf(
        words("Steps"),
        ordered(bulletItem("Open the file"), bulletItem("Check it"), bulletItem("Send it")),
        words("Outro"),
      );
    const chk = () =>
      noteOf(
        words("Tasks"),
        tasks(task("Buy milk", true), task("Call Anna"), task("Send the lease")),
        words("Outro"),
      );

    // bullets -> numbers (remove + add, and rewrite first + remove rest)
    expect(
      apply(five(), [
        ...rm(1, 2, 3),
        { kind: "add", after: 0, text: "1. Buy milk\n2. Call Anna\n3. Send the lease" },
      ]),
    ).toEqual(["Shopping", "1. Buy milk", "1. Call Anna", "1. Send the lease", "Outro"]);
    expect(
      apply(five(), [
        { kind: "rewrite", at: 1, text: "1. Buy milk\n2. Call Anna\n3. Send the lease" },
        ...rm(2, 3),
      ]),
    ).toEqual(["Shopping", "1. Buy milk", "1. Call Anna", "1. Send the lease", "Outro"]);

    // numbers -> bullets (remove + add, and rewrite first + remove rest)
    expect(
      apply(num(), [
        ...rm(1, 2, 3),
        { kind: "add", after: 0, text: "- Open the file\n- Check it\n- Send it" },
      ]),
    ).toEqual(["Steps", "- Open the file", "- Check it", "- Send it", "Outro"]);
    expect(
      apply(num(), [
        { kind: "rewrite", at: 1, text: "- Open the file\n- Check it\n- Send it" },
        ...rm(2, 3),
      ]),
    ).toEqual(["Steps", "- Open the file", "- Check it", "- Send it", "Outro"]);

    // checklist -> bullets (remove + add; note in-place rewrite of a task item with `- ` keeps the checklist per #3602)
    expect(
      apply(chk(), [
        ...rm(1, 2, 3),
        { kind: "add", after: 0, text: "- Buy milk\n- Call Anna\n- Send the lease" },
      ]),
    ).toEqual(["Tasks", "- Buy milk", "- Call Anna", "- Send the lease", "Outro"]);

    // checklist -> numbers (remove + add, and rewrite first + remove rest)
    expect(
      apply(chk(), [
        ...rm(1, 2, 3),
        { kind: "add", after: 0, text: "1. Buy milk\n2. Call Anna\n3. Send the lease" },
      ]),
    ).toEqual(["Tasks", "1. Buy milk", "1. Call Anna", "1. Send the lease", "Outro"]);
    expect(
      apply(chk(), [
        { kind: "rewrite", at: 1, text: "1. Buy milk\n2. Call Anna\n3. Send the lease" },
        ...rm(2, 3),
      ]),
    ).toEqual(["Tasks", "1. Buy milk", "1. Call Anna", "1. Send the lease", "Outro"]);

    // bullets -> checklist (remove + add)
    expect(
      apply(five(), [
        ...rm(1, 2, 3),
        { kind: "add", after: 0, text: "- [ ] Buy milk\n- [ ] Call Anna\n- [ ] Send the lease" },
      ]),
    ).toEqual(["Shopping", "[ ] Buy milk", "[ ] Call Anna", "[ ] Send the lease", "Outro"]);

    // three bullets as 1. plus one new 1. -> four numbered
    expect(
      apply(five(), [
        ...rm(1, 2, 3),
        {
          kind: "add",
          after: 0,
          text: "1. Call Anna\n2. Buy milk\n3. Send the lease\n4. Pay rent",
        },
      ]),
    ).toEqual([
      "Shopping",
      "1. Call Anna",
      "1. Buy milk",
      "1. Send the lease",
      "1. Pay rent",
      "Outro",
    ]);
  });

  it("ignores fenced code blocks and prior lists when reading written kinds for a moved nested list", () => {
    const mk = () =>
      noteOf(
        words("Plan"),
        ordered(
          {
            type: "listItem",
            content: [words("Parent A"), ordered(bulletItem("Child A1"), bulletItem("Child A2"))],
          },
          bulletItem("Parent B"),
        ),
        words("Outro"),
      );
    const rm = [1, 2, 3, 4].map((at) => ({ kind: "remove", at }) as NamedChange);
    const add = (text: string) => [...rm, { kind: "add", after: 5, text } as NamedChange];

    // After a fenced code block containing `- x` lines, the moved numbered list stays numbered
    expect(
      apply(mk(), add("```\n- x\n- y\n```\n\n1. Parent A\n1. Child A1\n2. Child A2\n2. Parent B")),
    ).toEqual([
      "Plan",
      "Outro",
      "- x\n- y",
      "1. Parent A",
      "  1. Child A1",
      "  1. Child A2",
      "1. Parent B",
    ]);

    // After a nested bullet list, the moved numbered list stays numbered and nested
    expect(
      apply(
        mk(),
        add(
          "- New bullet\n  1. in it\n\nThen\n\n1. Parent A\n1. Child A1\n2. Child A2\n2. Parent B",
        ),
      ),
    ).toEqual([
      "Plan",
      "Outro",
      "- New bullet",
      "  1. in it",
      "Then",
      "1. Parent A",
      "  1. Child A1",
      "  1. Child A2",
      "1. Parent B",
    ]);

    // After a paragraph with a marker-like second line, the moved numbered list stays numbered
    expect(
      apply(
        mk(),
        add(
          "Price 2027\n- 5 is a loss\n\nThen\n\n1. Parent A\n1. Child A1\n2. Child A2\n2. Parent B",
        ),
      ),
    ).toEqual([
      "Plan",
      "Outro",
      "Price 2027",
      "- 5 is a loss",
      "Then",
      "1. Parent A",
      "  1. Child A1",
      "  1. Child A2",
      "1. Parent B",
    ]);

    // Nested numbered list converted to bullets keeps nesting and becomes bullets
    expect(apply(mk(), add("- Parent A\n- Child A1\n- Child A2\n- Parent B"))).toEqual([
      "Plan",
      "Outro",
      "- Parent A",
      "  - Child A1",
      "  - Child A2",
      "- Parent B",
    ]);
  });

  it("keeps nested mixed-kind siblings under their parent when moved as read", () => {
    const mixed = noteOf(
      bullets(
        bulletItem("Parent", bullets(bulletItem("Child one")), tasks(task("Book venue", true))),
      ),
      words("Outro"),
    );
    expect(
      apply(mixed, [
        { kind: "remove", at: 0 },
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        { kind: "add", after: 3, text: "- Parent\n- Child one\n- [x] Book venue" },
      ]),
    ).toEqual(["Outro", "- Parent", "  - Child one", "  [x] Book venue"]);

    // Adding an unmatched bullet between two nested tasks produces schema-valid nested lists
    const tasksWithNew = noteOf(
      bullets(bulletItem("Parent", tasks(task("Book venue", true), task("Send invites", true)))),
      words("Outro"),
    );
    expect(
      apply(tasksWithNew, [
        { kind: "remove", at: 0 },
        { kind: "remove", at: 1 },
        { kind: "remove", at: 2 },
        {
          kind: "add",
          after: 3,
          text: "- Parent\n- [x] Book venue\n- New item\n- [x] Send invites",
        },
      ]),
    ).toEqual(["Outro", "- Parent", "  [x] Book venue", "  - New item", "  [x] Send invites"]);
  });
});
