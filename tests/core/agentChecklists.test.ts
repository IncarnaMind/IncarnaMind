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

describe("list rebuild preserves untouched paragraphs beside removed children and cited removals", () => {
  const collectTexts = (blocks: Y.XmlFragment): string[] => {
    const out: string[] = [];
    const visit = (node: NodeJSON) => {
      if (node.type === "paragraph") {
        const joined = (node.content ?? []).map((c) => c.text ?? "").join("");
        if (joined) out.push(joined);
        return;
      }
      for (const child of node.content ?? []) visit(child);
    };
    for (const child of blocks.toArray()) {
      if (child instanceof Y.XmlElement) visit(nodeOf(child));
    }
    return out;
  };

  const orderedCount = (blocks: Y.XmlFragment): number => {
    let n = 0;
    const visit = (node: NodeJSON) => {
      if (node.type === "orderedList") n += 1;
      for (const child of node.content ?? []) visit(child);
    };
    for (const child of blocks.toArray()) {
      if (child instanceof Y.XmlElement) visit(nodeOf(child));
    }
    return n;
  };

  const runBothOutcomes = (build: () => NodeJSON[], changes: readonly NamedChange[]) => {
    const run = (outcome: "accept" | "reject") => {
      const { doc, blocks } = noteOf(...build());
      doc.transact(() => proposeNamed(blocks, read(blocks), changes, optionsWith(nextId)));
      doc.transact(() => decideProposals(blocks, () => true, outcome));
      return { blocks, texts: collectTexts(blocks), ordered: orderedCount(blocks) };
    };
    return { accepted: run("accept"), rejected: run("reject") };
  };

  it("keeps Tail and numbers Inner when Extra is removed from the same bullet item (EN, between two nested lists, ZH, and checklist)", () => {
    // 1. English: Outer, Extra (removed), nested bullet Inner, Tail; sibling Sibling
    const en = runBothOutcomes(
      () => [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [words("Outer"), words("Extra"), bullets("Inner"), words("Tail")],
            },
            { type: "listItem", content: [words("Sibling")] },
          ],
        },
      ],
      [
        rewrite(0, "1. Outer"),
        { kind: "remove", at: 1 },
        rewrite(2, "1. Inner"),
        rewrite(4, "2. Sibling"),
      ],
    );
    expect(en.accepted.texts).toEqual(["Outer", "Inner", "Tail", "Sibling"]);
    expect(en.accepted.ordered).toBe(2);
    expect(en.rejected.texts).toEqual(["Outer", "Extra", "Inner", "Tail", "Sibling"]);
    expect(en.rejected.ordered).toBe(0);

    // 2. Extra between two nested lists
    const between = runBothOutcomes(
      () => [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                words("Outer"),
                bullets("Inner A"),
                words("Extra"),
                bullets("Inner B"),
                words("Tail"),
              ],
            },
            { type: "listItem", content: [words("Sibling")] },
          ],
        },
      ],
      [
        rewrite(0, "1. Outer"),
        rewrite(1, "1. Inner A"),
        { kind: "remove", at: 2 },
        rewrite(3, "1. Inner B"),
        rewrite(5, "2. Sibling"),
      ],
    );
    expect(between.accepted.texts).toEqual(["Outer", "Inner A", "Inner B", "Tail", "Sibling"]);
    expect(between.accepted.ordered).toBe(3);
    expect(between.rejected.texts).toEqual([
      "Outer",
      "Inner A",
      "Extra",
      "Inner B",
      "Tail",
      "Sibling",
    ]);

    // 3. Chinese: 外层条目, 多余段落 (removed), 嵌套 内层条目, 尾部保留句; 兄弟 同行条目
    const zh = runBothOutcomes(
      () => [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                words("外层条目"),
                words("多余段落"),
                bullets("内层条目"),
                words("尾部保留句"),
              ],
            },
            { type: "listItem", content: [words("同行条目")] },
          ],
        },
      ],
      [
        rewrite(0, "1. 外层条目"),
        { kind: "remove", at: 1 },
        rewrite(2, "1. 内层条目"),
        rewrite(4, "2. 同行条目"),
      ],
    );
    expect(zh.accepted.texts).toEqual(["外层条目", "内层条目", "尾部保留句", "同行条目"]);
    expect(zh.accepted.ordered).toBe(2);
    expect(zh.rejected.texts).toEqual([
      "外层条目",
      "多余段落",
      "内层条目",
      "尾部保留句",
      "同行条目",
    ]);

    // 4. Checklist item with Extra removed, nested checklist converted, Tail preserved
    const checklist = runBothOutcomes(
      () => [
        tasks(
          task(
            "Outer task",
            false,
            words("Extra note"),
            tasks(task("Inner task")),
            words("Tail note"),
          ),
          task("Second task"),
        ),
      ],
      [
        rewrite(0, "1. Outer task"),
        { kind: "remove", at: 1 },
        rewrite(2, "1. Inner task"),
        rewrite(4, "2. Second task"),
      ],
    );
    expect(checklist.accepted.texts).toEqual([
      "Outer task",
      "Inner task",
      "Tail note",
      "Second task",
    ]);
    expect(checklist.accepted.ordered).toBe(2);
    expect(checklist.rejected.texts).toEqual([
      "Outer task",
      "Extra note",
      "Inner task",
      "Tail note",
      "Second task",
    ]);
  });

  it("updates the Citation tally when removing a cited bullet while converting a sibling to numbered", () => {
    const citedAlpha: NodeJSON = {
      type: "paragraph",
      attrs: { id: nextId() },
      content: [
        { type: "text", text: "Alpha cited claim." },
        {
          type: CITATION_NODE,
          attrs: {
            id: nextId(),
            documentId: "doc-1",
            documentName: "Filing.pdf",
            quote: "Alpha cited claim.",
          },
        },
      ],
    };
    const { accepted, rejected } = runBothOutcomes(
      () => [
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [citedAlpha] },
            { type: "listItem", content: [words("Beta plain item.")] },
          ],
        },
      ],
      [{ kind: "remove", at: 0 }, rewrite(1, "1. Beta plain item.")],
    );
    expect(accepted.texts).toEqual(["Beta plain item."]);
    expect(accepted.ordered).toBe(1);
    expect(rejected.texts).toEqual(["Alpha cited claim.", "Beta plain item."]);
  });

  it("property guard: every unnamed sentence survives exactly once on accept and reject across 40 seeded nested list edits", () => {
    let seed = 4242;
    const rnd = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const listKinds = ["bulletList", "orderedList", "taskList"] as const;
    for (let trial = 0; trial < 40; trial++) {
      const outerKind = listKinds[rnd(3)] as (typeof listKinds)[number];
      const itemType = outerKind === "taskList" ? "taskItem" : "listItem";
      let seq = 0;
      const tag = (label: string) => `${label}-t${trial}-${++seq}`;
      const buildDoc = (): NodeJSON[] => {
        const items: NodeJSON[] = [];
        const itemCount = 2 + rnd(3);
        for (let i = 0; i < itemCount; i++) {
          const children: NodeJSON[] = [words(tag("lead"))];
          if (rnd(2) === 0) children.push(words(tag("extra")));
          if (rnd(2) === 0) {
            const innerKind = listKinds[rnd(3)] as (typeof listKinds)[number];
            const innerItem = innerKind === "taskList" ? "taskItem" : "listItem";
            children.push({
              type: innerKind,
              content: Array.from({ length: 1 + rnd(2) }, () => ({
                type: innerItem,
                ...(innerKind === "taskList" ? { attrs: { checked: rnd(2) === 0 } } : {}),
                content: [words(tag("inner"))],
              })),
            });
          }
          if (rnd(2) === 0) children.push(words(tag("tail")));
          items.push({
            type: itemType,
            ...(outerKind === "taskList" ? { attrs: { checked: rnd(2) === 0 } } : {}),
            content: children,
          });
        }
        return [{ type: outerKind, content: items }];
      };

      const template = buildDoc();
      const { blocks: probeBlocks } = noteOf(...structuredClone(template));
      const named = read(probeBlocks);
      const changes: NamedChange[] = [];
      const namedIndices = new Set<number>();
      const targetPrefix = outerKind === "orderedList" ? "- " : "1. ";
      for (let at = 0; at < named.paragraphs.length; at++) {
        const raw = named.paragraphs[at]?.text ?? "";
        const body = raw.replace(/^(?:[-*] \[[ xX]\] |[-*] |\d+\. )/, "");
        const roll = rnd(4);
        if (roll === 0) {
          namedIndices.add(at);
          const isListLine = raw !== body;
          changes.push(rewrite(at, isListLine ? `${targetPrefix}${body}` : `${body} edited`));
        } else if (roll === 1 && changes.length > 0 && named.paragraphs.length > 2) {
          namedIndices.add(at);
          changes.push({ kind: "remove", at });
        }
      }
      if (changes.length === 0) {
        namedIndices.add(0);
        const body = (named.paragraphs[0]?.text ?? "").replace(
          /^(?:[-*] \[[ xX]\] |[-*] |\d+\. )/,
          "",
        );
        changes.push(rewrite(0, `${targetPrefix}${body}`));
      }
      const unnamed = named.paragraphs
        .filter((_, idx) => !namedIndices.has(idx))
        .map((p) => p.text.replace(/^(?:[-*] \[[ xX]\] |[-*] |\d+\. )/, ""));

      const { accepted, rejected } = runBothOutcomes(() => structuredClone(template), changes);
      for (const kept of unnamed) {
        expect(
          accepted.texts.filter((t) => t === kept).length,
          `trial ${trial} accept missing/duplicated ${kept}`,
        ).toBe(1);
        expect(
          rejected.texts.filter((t) => t === kept).length,
          `trial ${trial} reject missing/duplicated ${kept}`,
        ).toBe(1);
      }
    }
  });
});
