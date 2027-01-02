/**
 * A checklist as an AI reads and changes it (#3602): each item with its box, "- [ ]" or "- [x]", as
 * it writes one; a reworded item keeps the User's tick, and a tick the AI changes waits with the rest.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  HeldParagraph,
  type NamedChange,
  namedNote,
  proposeNamed,
  settledOf,
} from "../../src/core/agents/proposals";
import { createElement, type NodeJSON, nodeOf } from "../../src/core/answers/blocks";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { CITATION_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { decideProposals, pendingProposals } from "../../src/shared/proposals";
import { harbours, optionsWith } from "../helpers/agentChanges";

let ids = 0;
const nextId = () => `id-${++ids}`;
const words = (text: string): NodeJSON => ({
  type: "paragraph",
  attrs: { id: nextId() },
  content: [{ type: "text", text }],
});
const task = (text: string, checked = false, ...held: NodeJSON[]): NodeJSON => ({
  type: "taskItem",
  attrs: { checked },
  content: [words(text), ...held],
});
const tasks = (...items: NodeJSON[]): NodeJSON => ({ type: "taskList", content: items });
const bullets = (...items: string[]): NodeJSON => ({
  type: "bulletList",
  content: items.map((each) => ({ type: "listItem", content: [words(each)] })),
});

function noteOf(...nodes: NodeJSON[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  blocks.insert(0, nodes.map(createElement));
  return { doc, blocks };
}

const read = (blocks: Y.XmlFragment) =>
  namedNote(blocks, { citation: () => null, waiting: "", busy: "" });

/** A Note's lines: an item by its box, a bullet by its dash, a paragraph as it is, nested ones indented. */
function lines(blocks: Y.XmlFragment): string[] {
  const text = (node: NodeJSON): string =>
    node.type === CITATION_NODE
      ? "‹C›"
      : `${node.text ?? ""}${(node.content ?? []).map(text).join("")}`;
  const visit = (node: NodeJSON, indent: string): string[] => {
    if (!node.type.endsWith("Item")) {
      return node.type.endsWith("List")
        ? (node.content ?? []).flatMap((each) => visit(each, indent))
        : [`${indent}${text(node)}`];
    }
    const [first, ...held] = node.content ?? [];
    const box = node.type === "taskItem" ? (node.attrs?.checked === true ? "[x] " : "[ ] ") : "- ";
    return [
      `${indent}${box}${first ? text(first) : ""}`,
      ...held.flatMap((each) => visit(each, `${indent}  `)),
    ];
  };
  return blocks
    .toArray()
    .flatMap((each) => (each instanceof Y.XmlElement ? visit(nodeOf(each), "") : []));
}

function change(
  { doc, blocks }: ReturnType<typeof noteOf>,
  changes: readonly NamedChange[],
  outcome: "accept" | "reject" = "accept",
) {
  doc.transact(() => proposeNamed(blocks, read(blocks), changes, optionsWith(nextId)));
  doc.transact(() => decideProposals(blocks, () => true, outcome));
  return lines(blocks);
}

const rewrite = (at: number, text: string): NamedChange => ({ kind: "rewrite", at, text });

describe("a checklist, as an AI reads and changes it (#3602)", () => {
  // protects=an AI that reads a Note sees which items of a checklist are ticked; fails_when=an item reads as a plain paragraph, or a bullet whose own words start with a box reads as one
  it("reads with its boxes, and a box typed as words reads as words", () => {
    const { blocks } = noteOf(
      words("Actions"),
      tasks(task("Send the rota"), task("Book the room", true, tasks(task("Ask Priya")))),
      bullets("[ ] typed by hand", "plain"),
    );
    expect(read(blocks).text.split("\n\n")).toEqual([
      "¶1 Actions",
      "¶2 - [ ] Send the rota",
      "¶3 - [x] Book the room",
      "¶4 - [ ] Ask Priya",
      "¶5 - \\[ ] typed by hand",
      "¶6 - plain",
    ]);
  });

  // protects=a reworded item stays an item and keeps the User's tick, whether the AI writes its box, a dash or neither; fails_when=the tick goes, the item leaves its list, or the box lands as words
  it.each([
    "- [x] Send the rota by Friday",
    "- Send the rota by Friday",
    "Send the rota by Friday",
  ])("keeps the tick of an item reworded as %j", (text) => {
    const note = noteOf(tasks(task("Send the rota", true), task("Book the room")));
    expect(change(note, [rewrite(0, text)])).toEqual([
      "[x] Send the rota by Friday",
      "[ ] Book the room",
    ]);
  });

  // protects=an item ticked with a bullet Markdown has no list for, or with lines after it, keeps all its words; fails_when=the change takes the item out, or loses the lines after it
  it("ticks an item however the AI writes it, with what it writes after it", () => {
    const made = () => noteOf(tasks(task("Send the rota"), task("Book the room")));
    expect(change(made(), [rewrite(0, "• [x] Send the rota")])).toEqual([
      "[x] Send the rota",
      "[ ] Book the room",
    ]);
    expect(change(made(), [rewrite(0, "- [x] Send the rota today\n\nPriya has it.")])).toEqual([
      "[x] Send the rota today",
      "  Priya has it.",
      "[ ] Book the room",
    ]);
  });

  // protects=an AI can tick an item, alone or with new words, keeping what the item holds, and a decline leaves it as it was; fails_when=the tick stays, the User's words turn into the AI's, or a nested item is lost
  it("changes a tick the AI changes, and leaves it on a decline", () => {
    const made = () =>
      noteOf(tasks(task("Send the rota", false, tasks(task("Ask Priya"))), task("Book the room")));
    const ticked = made();
    expect(change(ticked, [rewrite(0, "- [x] Send the rota")])).toEqual([
      "[x] Send the rota",
      "  [ ] Ask Priya",
      "[ ] Book the room",
    ]);
    const [list] = ticked.blocks.toArray();
    expect(JSON.stringify(list instanceof Y.XmlElement && nodeOf(list))).not.toContain("generated");
    expect(
      change(made(), [rewrite(0, "- [x] Send the rota by Friday"), rewrite(1, "- [x] Ask Priya")]),
    ).toEqual(["[x] Send the rota by Friday", "  [x] Ask Priya", "[ ] Book the room"]);
    expect(change(made(), [rewrite(0, "- [x] Send the rota")], "reject")).toEqual([
      "[ ] Send the rota",
      "  [ ] Ask Priya",
      "[ ] Book the room",
    ]);
  });

  // protects=in one run, an item ticked and then reworded or unticked again reads and lands as last said, once; fails_when=the item stands twice, or the first tick stays
  it("takes a run's last word on an item", () => {
    for (const [text, expected] of [
      ["- [x] Send the rota by Friday", "[x] Send the rota by Friday"],
      ["- [ ] Send the rota", "[ ] Send the rota"],
    ] as const) {
      const { doc, blocks } = noteOf(tasks(task("Send the rota"), task("Book the room")));
      const own = new Set(["first", "second"]);
      const reading = () =>
        namedNote(
          blocks,
          { citation: () => null, waiting: "", busy: "", yours: " yours", yoursRemoved: " out" },
          { ownPending: own },
        );
      const write = (request: string, sent: string) =>
        doc.transact(() =>
          proposeNamed(blocks, reading(), [rewrite(0, sent)], {
            ...optionsWith(nextId),
            request,
            own,
          }),
        );
      write("first", "- [x] Send the rota");
      expect(reading().text.split("\n\n")).toEqual([
        "¶1 yours - [x] Send the rota",
        "¶2 - [ ] Book the room",
      ]);
      write("second", text);
      doc.transact(() => decideProposals(blocks, () => true, "accept"));
      expect(lines(blocks)).toEqual([expected, "[ ] Book the room"]);
    }
  });

  // protects=an item added after one goes into its checklist, and one taken out leaves no empty box; fails_when=the new item starts a list of its own, or the box stays
  it("adds to a checklist and takes out of it", () => {
    const made = () =>
      noteOf(tasks(task("Send the rota", true), task("Book the room")), words("End"));
    expect(change(made(), [{ kind: "add", after: 0, text: "- [ ] Call the harbour" }])).toEqual([
      "[x] Send the rota",
      "[ ] Call the harbour",
      "[ ] Book the room",
      "End",
    ]);
    expect(change(made(), [{ kind: "remove", at: 0 }])).toEqual(["[ ] Book the room", "End"]);
    expect(change(made(), [rewrite(1, "- [ ] Book the room\n- [ ] Pay for it")])).toEqual([
      "[x] Send the rota",
      "[ ] Book the room",
      "[ ] Pay for it",
      "End",
    ]);
  });

  // protects=a list the AI rewrites with a box on every item becomes one checklist in order with its Citations, and a single item boxed converts only that item while keeping siblings untouched; fails_when=the boxes land as words, the items come in reverse or apart, or a Citation is lost
  it("makes a list a checklist whole, and converts a single item cleanly", () => {
    const cited: NodeJSON = {
      type: "listItem",
      content: [
        {
          type: "paragraph",
          attrs: { id: nextId() },
          content: [
            { type: "text", text: "Book the room " },
            { type: CITATION_NODE, attrs: harbours },
          ],
        },
      ],
    };
    const made = () => {
      const list = bullets("Send the rota", "Call the harbour");
      return noteOf(words("Actions"), { ...list, content: [cited, ...(list.content ?? [])] });
    };
    expect(
      change(made(), [
        rewrite(3, "- [ ] Call the harbour"),
        rewrite(1, "- [ ] Book the big room [kept:1]"),
        rewrite(2, "- [x] Send the rota"),
      ]),
    ).toEqual([
      "Actions",
      "[ ] Book the big room ‹C›",
      "[x] Send the rota",
      "[ ] Call the harbour",
    ]);
    const part = made();
    expect(change(part, [rewrite(2, "- [ ] Send the rota")])).toEqual([
      "Actions",
      "- Book the room ‹C›",
      "[ ] Send the rota",
      "- Call the harbour",
    ]);
  });

  // protects=plain bullets stay bullets, and a bullet whose words start with a box keeps them; fails_when=a reword turns either into a checklist
  it("leaves a plain list as it is", () => {
    const made = () => noteOf(bullets("[ ] typed by hand", "Send the rota"));
    expect(
      change(made(), [rewrite(0, "- \\[ ] typed by me"), rewrite(1, "- Send the rota on Friday")]),
    ).toEqual(["- [ ] typed by me", "- Send the rota on Friday"]);
  });

  // protects=rebuilding a list never strips another request's waiting Proposal on an untouched sibling; fails_when=a second request duplicates or clears a pending sibling tick
  it("holds a list conversion when an untouched sibling already has another request's waiting change", () => {
    const { doc, blocks } = noteOf(tasks(task("Send the rota"), task("Book the room")));
    doc.transact(() =>
      proposeNamed(blocks, read(blocks), [rewrite(0, "- [x] Send the rota")], {
        ...optionsWith(nextId),
        request: "req-first",
      }),
    );
    expect(() =>
      doc.transact(() =>
        proposeNamed(blocks, read(blocks), [rewrite(1, "1. Book the room")], {
          ...optionsWith(nextId),
          request: "req-second",
        }),
      ),
    ).toThrow(HeldParagraph);
    expect(pendingProposals(blocks).every((p) => p.request === "req-first")).toBe(true);
  });

  // protects=an AI writing on an older reading can't undo a tick the User has just made; fails_when=the Note reads as the same version after a tick
  it("reads as another version once the User ticks an item", () => {
    const { blocks } = noteOf(tasks(task("Send the rota")));
    const before = settledOf(blocks, "pairing", () => true);
    const item = (blocks.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    item.setAttribute("checked", true as unknown as string);
    const after = settledOf(blocks, "pairing", () => true);
    expect(after.version).not.toBe(before.version);
    expect([...after.kept.values()]).not.toEqual([...before.kept.values()]);
  });
});

describe("Markdown with boxes (#3602)", () => {
  const shape = (markdown: string, streaming = false) =>
    lines(noteOf(...markdownToBlocks(markdown, { streaming })).blocks);

  // protects=a line with a box is an item of a checklist, nested too, and what only looks like one stays as written; fails_when=the box lands as words, or a link, a numbered item or a box with no space becomes a checkbox
  it("makes a checklist of lines with a box, and of nothing else", () => {
    expect(shape("- [ ] Send **the** rota\n  - [X] Ask Priya\n- [x] Book")).toEqual([
      "[ ] Send the rota",
      "  [x] Ask Priya",
      "[x] Book",
    ]);
    expect(shape("- [x](https://a.example)\n- [ ]no space\n- \\[ ] escaped")).toEqual([
      "- x",
      "- [ ]no space",
      "- [ ] escaped",
    ]);
    expect(shape("1. [ ] numbered")).toEqual(["- [ ] numbered"]);
  });

  // protects=a list the AI writes with a box on some of its items is one checklist, in order; fails_when=it falls apart into a checklist and bullets
  it("makes one checklist of a list where only some lines have a box", () => {
    for (const sent of [
      "- Send the rota\n- [x] Book\n- Pay",
      "- [ ] Send the rota\n- [x] Book\n- Pay",
    ]) {
      expect(markdownToBlocks(sent).map((each) => each.type)).toEqual(["taskList"]);
      expect(shape(sent)).toEqual(["[ ] Send the rota", "[x] Book", "[ ] Pay"]);
      expect(change(noteOf(words("Actions")), [{ kind: "add", after: 0, text: sent }])).toEqual([
        "Actions",
        "[ ] Send the rota",
        "[x] Book",
        "[ ] Pay",
      ]);
    }
  });

  // protects=while a reply streams, a half-written box never shows as words; fails_when=“- [” flashes before its checkbox
  it("holds a half-written box back while the text streams", () => {
    for (const start of ["- [", "- [ ", "- [x", "- [x]"]) {
      expect(shape(`- [ ] Send the rota\n${start}`, true)).toEqual(["[ ] Send the rota"]);
    }
    expect(shape("- [ ] Send the rota\n- [x] B", true)).toEqual(["[ ] Send the rota", "[x] B"]);
  });
});
