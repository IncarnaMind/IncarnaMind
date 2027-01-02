/**
 * Selected list items, table cells, quotes, task items, Word numbered lists, and folded Answers
 * apply at once (with one Undo) when a change stays inside the selection, and wait when a change
 * reaches outside it (#4921). Drives the real TipTap EditorState -> `selectedForRequest` ->
 * `core.askInNote` -> real MCP `propose_changes` -> `applyAskedChanges` -> `undoAskedChanges`.
 */
import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { NoteSelectionBlock, NoteTurnEvent } from "../../src/core/api";
import { foldToggled, questionFoldPlugin } from "../../src/renderer/src/editor/questionFold";
import { selectedForRequest } from "../../src/renderer/src/noteAskSelection";
import { translate } from "../../src/shared/i18n";
import { NODE_CHARACTER } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { paragraph, wordFile } from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const mindIdOf = (request: RunRequest) => request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";

function runner(act: (agent: Agent, request: RunRequest) => Promise<RunEnd>): OwnAiRunner {
  return {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client: string) => client === "claude-code",
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        return await act(agent, request);
      } finally {
        await agent.close();
      }
    },
  };
}

/** Builds a TipTap EditorState directly from the Mind's live ProseMirror document. */
function editorStateOf(doc: ProseMirrorNode, withFold = false): EditorState {
  return EditorState.create({
    doc,
    plugins: withFold ? [questionFoldPlugin("mind-1")] : [],
  });
}

function spanOf(
  state: EditorState,
  needle: string,
  blockId?: string,
): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  state.doc.descendants((node, pos) => {
    if (found) return false;
    if (blockId !== undefined && node.attrs.id !== blockId) return true;
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, " ", () => NODE_CHARACTER);
    const index = text.indexOf(needle);
    if (index < 0) return false;
    let pmOffset = 0;
    let plainOffset = 0;
    let fromOffset = -1;
    let toOffset = -1;
    const endPlain = index + needle.length;
    node.forEach((child) => {
      if (child.isText) {
        const len = (child.text ?? "").length;
        if (fromOffset < 0 && index >= plainOffset && index <= plainOffset + len) {
          fromOffset = pmOffset + (index - plainOffset);
        }
        if (toOffset < 0 && endPlain >= plainOffset && endPlain <= plainOffset + len) {
          toOffset = pmOffset + (endPlain - plainOffset);
        }
        plainOffset += len;
      } else {
        if (fromOffset < 0 && index === plainOffset) fromOffset = pmOffset;
        if (toOffset < 0 && endPlain === plainOffset + 1) toOffset = pmOffset + child.nodeSize;
        plainOffset += 1;
      }
      pmOffset += child.nodeSize;
    });
    if (fromOffset >= 0 && toOffset >= 0) {
      found = { from: pos + 1 + fromOffset, to: pos + 1 + toOffset };
    }
    return false;
  });
  if (!found) throw new Error(`Span "${needle}" (blockId=${blockId ?? "any"}) not found.`);
  return found;
}

function cellPosOf(state: EditorState, blockId: string): number {
  let found = -1;
  state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      let has = false;
      node.descendants((child) => {
        if (child.attrs.id === blockId) has = true;
      });
      if (has) {
        found = pos;
        return false;
      }
    }
    return true;
  });
  if (found < 0) throw new Error(`Cell for blockId=${blockId} not found.`);
  return found;
}

function textSelection(
  doc: ProseMirrorNode,
  fromNeedle: string,
  fromBlockId?: string,
  toNeedle?: string,
  toBlockId?: string,
): { quote: string; selection: NoteSelectionBlock[] } {
  const base = editorStateOf(doc);
  const start = spanOf(base, fromNeedle, fromBlockId);
  const end = toNeedle !== undefined ? spanOf(base, toNeedle, toBlockId ?? fromBlockId) : start;
  const state = base.apply(
    base.tr.setSelection(TextSelection.create(base.doc, start.from, end.to)),
  );
  const selected = selectedForRequest(state);
  if (!selected) throw new Error("Expected non-null selection.");
  return selected;
}

function cellSelection(
  doc: ProseMirrorNode,
  fromBlockId: string,
  toBlockId: string,
): { quote: string; selection: NoteSelectionBlock[] } {
  const base = editorStateOf(doc);
  const state = base.apply(
    base.tr.setSelection(
      CellSelection.create(base.doc, cellPosOf(base, fromBlockId), cellPosOf(base, toBlockId)),
    ),
  );
  const selected = selectedForRequest(state);
  if (!selected) throw new Error("Expected non-null cell selection.");
  return selected;
}

/** Finds every `¶N` paragraph name whose line or cell holds `needle` (or the Nth match, 0-based). */
function nameHolding(markdown: string, needle: string, occurrence = 0): string {
  const matches: string[] = [];
  for (const line of markdown.split("\n")) {
    if (line.trimStart().startsWith("|")) {
      for (const cell of line.split("|")) {
        if (!cell.includes(needle)) continue;
        const name = cell.match(/¶\d+/)?.[0];
        if (name) matches.push(name);
      }
    } else if (line.includes(needle)) {
      const name = line.match(/¶\d+/)?.[0];
      if (name) matches.push(name);
    }
  }
  const hit = matches[occurrence];
  if (!hit)
    throw new Error(`Could not find ¶N holding "${needle}" (#${occurrence}) in:\n${markdown}`);
  return hit;
}

interface ProposedResult {
  status: string;
  why?: string;
}

interface ScenarioOutcome {
  proposed: ProposedResult;
  end: NoteTurnEvent;
  before: JSONContent;
  afterApply: JSONContent;
  afterUndo: JSONContent | null;
}

async function runAsk(options: {
  blocks?: JSONContent[];
  importDocx?: Buffer;
  language?: "en" | "zh-CN";
  select: (doc: ProseMirrorNode) => { quote: string; selection: NoteSelectionBlock[] };
  propose: (markdown: string) => Array<{ paragraph: string; text?: string; remove?: boolean }>;
  words?: string;
}): Promise<ScenarioOutcome> {
  let proposed: ProposedResult = { status: "" };
  const ownAi = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    const read = structured<{ markdown: string; version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
    );
    const changes = options.propose(read.markdown);
    proposed = structured<ProposedResult>(
      await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: read.version, changes },
      }),
    );
    return { kind: "finished", reply: "" };
  });
  const started = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const { core, dataDir } = started;
  try {
    if (options.language) await core.updateSettings({ user: { language: options.language } });
    const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
    await core.setAgentsEnabled(true);
    await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });

    let mindId: string;
    let client: Awaited<ReturnType<typeof connectToMind>>;
    if (options.importDocx) {
      const imported = await importWordBytes(core, dataDir, options.importDocx, {
        name: "Clauses.docx",
        origin: "own",
      });
      mindId = imported.mindId;
      client = imported.client;
      await core.moveToFolder({ mindIds: [mindId], folderId: folder.id });
    } else {
      const created = await core.createMind({
        title: "Harbour notes",
        folderId: folder.id,
      });
      mindId = created.id;
      client = await connectToMind(core, mindId);
      writeMind(client, options.blocks ?? []);
      await client.settled();
    }

    const beforeDoc = readMind(client);
    const before = beforeDoc.toJSON();
    const { quote, selection } = options.select(beforeDoc);
    let resolveEnd!: (event: NoteTurnEvent) => void;
    const ended = new Promise<NoteTurnEvent>((resolve) => {
      resolveEnd = resolve;
    });
    const off = core.on("agents.noteTurn", (event) => {
      if (event.state !== "working") resolveEnd(event);
    });
    try {
      const start = await core.askInNote({
        mindId,
        words: options.words ?? "Update selected words",
        quote,
        selection,
      });
      expect(start.kind).toBe("started");
      const end = await ended;
      await client.settled();
      let afterApply = readMind(client).toJSON();
      let afterUndo: JSONContent | null = null;
      if (end.applied.length > 0) {
        const applied = await core.applyAskedChanges({
          answerId: end.turnId,
          mindId,
          requests: end.applied.map((each) => each.request),
        });
        await client.settled();
        afterApply = readMind(client).toJSON();
        expect(applied?.undoId).toBeTruthy();
        await core.undoAskedChanges(applied?.undoId ?? "");
        await client.settled();
        afterUndo = readMind(client).toJSON();
      }
      return { proposed, end, before, afterApply, afterUndo };
    } finally {
      off();
    }
  } finally {
    await core.close();
  }
}

function assertAppliedAndUndone(outcome: ScenarioOutcome): void {
  expect(outcome.proposed.status).toBe("applied");
  expect(outcome.proposed.why).toBeUndefined();
  expect(outcome.end.applied).toHaveLength(1);
  expect(outcome.end.waiting).toEqual([]);
  expect(outcome.afterApply).not.toEqual(outcome.before);
  expect(outcome.afterUndo).toEqual(outcome.before);
}

function assertWaits(outcome: ScenarioOutcome, language: "en" | "zh-CN" = "en"): void {
  expect(outcome.proposed.status).toBe("waiting");
  expect(outcome.proposed.why).toBe(translate(language, "agents.propose.outsideSelection"));
  expect(outcome.end.applied).toEqual([]);
  expect(outcome.end.waiting).toHaveLength(1);
}

function assertWaitsDropping(
  outcome: ScenarioOutcome,
  quote: string,
  language: "en" | "zh-CN" = "en",
): void {
  expect(outcome.proposed.status).toBe("waiting");
  expect(outcome.proposed.why).toContain(quote);
  expect(outcome.proposed.why).not.toBe(translate(language, "agents.propose.outsideSelection"));
  expect(outcome.end.applied).toEqual([]);
  expect(outcome.end.waiting).toHaveLength(1);
}

const p = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

const li = (id: string, text: string, nested?: JSONContent): JSONContent => ({
  type: "listItem",
  content: nested ? [p(id, text), nested] : [p(id, text)],
});

function numberingXml(
  defs: readonly {
    id: number;
    levels: readonly { ilvl: number; format: string; text: string }[];
  }[],
): string {
  const abstracts = defs
    .map(
      (def) =>
        `<w:abstractNum w:abstractNumId="${def.id}">${def.levels
          .map(
            (lvl) =>
              `<w:lvl w:ilvl="${lvl.ilvl}"><w:start w:val="1"/><w:numFmt w:val="${lvl.format}"/><w:lvlText w:val="${lvl.text}"/></w:lvl>`,
          )
          .join("")}</w:abstractNum>`,
    )
    .join("");
  const nums = defs
    .map((def) => `<w:num w:numId="${def.id + 1}"><w:abstractNumId w:val="${def.id}"/></w:num>`)
    .join("");
  return `${abstracts}${nums}`;
}

const listPara = (numId: number, ilvl: number, text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

beforeAll(async () => {
  await buildAgentShim();
});

describe("selection apply inside nested Blocks (#4921)", () => {
  // protects=bullet list selections (whole item, half item, three items, nested item, last item, paragraph-to-list, list-to-paragraph) apply at once with one Undo when inside and wait when outside; fails_when=valid nested selection edits wait with outsideSelection or outside edits apply
  it("applies inside and waits outside for bullet lists, nested items, and paragraph boundaries", async () => {
    const blocks: JSONContent[] = [
      p("above", "Summary above the list."),
      {
        type: "bulletList",
        attrs: { id: "bl-1" },
        content: [
          li("i1", "First berth needs timber.", {
            type: "bulletList",
            attrs: { id: "bl-nested" },
            content: [li("i1a", "Nested cleat inspection.")],
          }),
          li("i2", "Second berth needs paint."),
          li("i3", "Third berth needs lights."),
          li("i4", "Last berth needs fenders."),
        ],
      },
      p("below", "Closing below the list."),
    ];

    // 1. One item whole: inside applies (and Undo restores), neighbour waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "Second berth needs paint.", "i2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Second berth"), text: "- Second berth needs fresh paint." },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "Second berth needs paint.", "i2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Third berth"), text: "- Third berth needs new lights." },
        ],
      }),
    );

    // 2. Half of an item: inside applies, touching unselected prefix waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "needs paint", "i2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Second berth"), text: "- Second berth requires coating." },
        ],
      }),
    );
    assertWaitsDropping(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "needs paint", "i2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Second berth"), text: "- Outer berth requires coating." },
        ],
      }),
      "Second berth",
    );

    // 3. Three items: changing all three applies; touching the fourth waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) =>
          textSelection(b, "Second berth needs paint.", "i2", "Last berth needs fenders.", "i4"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Second berth"), text: "- Second berth painted." },
          { paragraph: nameHolding(md, "Third berth"), text: "- Third berth lit." },
          { paragraph: nameHolding(md, "Last berth"), text: "- Last berth fendered." },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks,
        select: (b) =>
          textSelection(b, "Second berth needs paint.", "i2", "Third berth needs lights.", "i3"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Second berth"), text: "- Second berth painted." },
          { paragraph: nameHolding(md, "Last berth"), text: "- Last berth fendered." },
        ],
      }),
    );

    // 4. Item and its nested child: both selected applies; parent-only selected + nested edited waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) =>
          textSelection(b, "First berth needs timber.", "i1", "Nested cleat inspection.", "i1a"),
        propose: (md) => [
          { paragraph: nameHolding(md, "First berth"), text: "- First berth needs oak timber." },
          { paragraph: nameHolding(md, "Nested cleat"), text: "- Nested bollard inspection." },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "First berth needs timber.", "i1"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Nested cleat"), text: "- Nested bollard inspection." },
        ],
      }),
    );

    // 5. Last item of a list: inside applies, paragraph below waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "Last berth needs fenders.", "i4"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Last berth"), text: "- Last berth needs rubber fenders." },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "Last berth needs fenders.", "i4"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Closing below"), text: "Altered closing." },
        ],
      }),
    );

    // 6. From paragraph above into list: inside applies, unselected start of above paragraph waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "above the list.", "above", "First berth", "i1"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Summary above"), text: "Summary heading the list." },
          { paragraph: nameHolding(md, "First berth"), text: "- North berth needs timber." },
        ],
      }),
    );
    assertWaitsDropping(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "above the list.", "above", "First berth", "i1"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Summary above"), text: "Overview heading the list." },
        ],
      }),
      "Summary",
    );

    // 7. From list into paragraph below: inside applies, unselected tail of below paragraph waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "needs fenders.", "i4", "Closing", "below"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Last berth"), text: "- Last berth needs bumpers." },
          { paragraph: nameHolding(md, "Closing below"), text: "Wrap-up below the list." },
        ],
      }),
    );
    assertWaitsDropping(
      await runAsk({
        blocks,
        select: (b) => textSelection(b, "needs fenders.", "i4", "Closing", "below"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Closing below"), text: "Wrap-up after everything." },
        ],
      }),
      "below the list.",
    );
  });

  // protects=Word-imported numbered lists with customNumbering, task lists, blockquotes, and Chinese items apply inside (preserving customNumbering/checked) and wait outside; fails_when=custom markers or wrappers break matching
  it("applies inside and waits outside for Word numbered lists, task lists, and blockquotes", async () => {
    const docx = wordFile({
      body: [
        listPara(1, 0, "甲方应在三十日内支付费用。"),
        listPara(1, 0, "乙方应在十日内提交报告。"),
        paragraph("普通尾段。"),
      ].join(""),
      numbering: numberingXml([
        { id: 0, levels: [{ ilvl: 0, format: "chineseCountingThousand", text: "第%1条" }] },
      ]),
    });

    // Word numbered list in Chinese: inside applies and keeps customNumbering; outside item waits.
    const wordInside = await runAsk({
      importDocx: docx,
      language: "zh-CN",
      select: (b) => textSelection(b, "三十日"),
      propose: (md) => [
        { paragraph: nameHolding(md, "三十日"), text: "1. 甲方应在十五日内支付费用。" },
      ],
    });
    assertAppliedAndUndone(wordInside);
    expect(JSON.stringify(wordInside.afterApply)).toContain("chineseCountingThousand");

    assertWaitsDropping(
      await runAsk({
        importDocx: docx,
        language: "zh-CN",
        select: (b) => textSelection(b, "三十日"),
        propose: (md) => [
          { paragraph: nameHolding(md, "十日内"), text: "1. 乙方应在五日内提交报告。" },
        ],
      }),
      "甲方应在",
      "zh-CN",
    );

    // Task list: inside applies and preserves checked state; neighbour waits.
    const taskBlocks: JSONContent[] = [
      {
        type: "taskList",
        attrs: { id: "tl-1" },
        content: [
          { type: "taskItem", attrs: { checked: true }, content: [p("t1", "Inspect north crane")] },
          { type: "taskItem", attrs: { checked: false }, content: [p("t2", "Order spare cables")] },
        ],
      },
    ];
    const taskInside = await runAsk({
      blocks: taskBlocks,
      select: (b) => textSelection(b, "north crane", "t1"),
      propose: (md) => [{ paragraph: nameHolding(md, "north crane"), text: "Inspect west crane" }],
    });
    assertAppliedAndUndone(taskInside);
    expect(JSON.stringify(taskInside.afterApply)).toContain('"checked":true');
    // Sent back with the box it is read with, it is the same change; another tick is beside the words.
    const selected = {
      blocks: taskBlocks,
      select: (b: ProseMirrorNode) => textSelection(b, "north crane", "t1"),
    };
    const boxed = await runAsk({
      ...selected,
      propose: (md) => [
        { paragraph: nameHolding(md, "north crane"), text: "- [x] Inspect west crane" },
      ],
    });
    assertAppliedAndUndone(boxed);
    expect(JSON.stringify(boxed.afterApply)).toContain('"checked":true');
    assertWaits(
      await runAsk({
        ...selected,
        propose: (md) => [
          { paragraph: nameHolding(md, "north crane"), text: "- [ ] Inspect west crane" },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: taskBlocks,
        select: (b) => textSelection(b, "north crane", "t1"),
        propose: (md) => [
          { paragraph: nameHolding(md, "spare cables"), text: "Order steel cables" },
        ],
      }),
    );

    // Blockquote: inside applies; second paragraph of quote waits.
    const quoteBlocks: JSONContent[] = [
      {
        type: "blockquote",
        attrs: { id: "bq-1" },
        content: [
          p("q1", "Winter tides reached four metres."),
          p("q2", "Harbour gates stayed shut."),
        ],
      },
    ];
    assertAppliedAndUndone(
      await runAsk({
        blocks: quoteBlocks,
        select: (b) => textSelection(b, "four metres", "q1"),
        propose: (md) => [
          {
            paragraph: nameHolding(md, "Winter tides"),
            text: "> Winter tides reached five metres.",
          },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: quoteBlocks,
        select: (b) => textSelection(b, "four metres", "q1"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Harbour gates"), text: "> Harbour gates opened early." },
        ],
      }),
    );
  });

  // protects=table cells (one cell, partial cell, escaped pipe, pipe-table rewrite of only the selected cell, multi-cell row/column CellSelection, and header cells) apply inside and wait outside; fails_when=table cell edits wait or unselected cells apply
  it("applies inside and waits outside for table cells, header cells, CellSelection, and pipe-table rewrites", async () => {
    const tableBlocks: JSONContent[] = [
      {
        type: "table",
        attrs: { id: "tbl-1" },
        content: [
          {
            type: "tableRow",
            content: [
              { type: "tableHeader", content: [p("h1", "Vessel")] },
              { type: "tableHeader", content: [p("h2", "Tonnage")] },
              { type: "tableHeader", content: [p("h3", "Notes")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [p("r1c1", "Atlas")] },
              { type: "tableCell", content: [p("r1c2", "12,000 tonnes")] },
              { type: "tableCell", content: [p("r1c3", "East | Pier")] },
            ],
          },
          {
            type: "tableRow",
            content: [
              { type: "tableCell", content: [p("r2c1", "Borealis")] },
              { type: "tableCell", content: [p("r2c2", "9,500 tonnes")] },
              { type: "tableCell", content: [p("r2c3", "West berth")] },
            ],
          },
        ],
      },
    ];

    // 1. One table cell partial rewrite (and escaped pipe inside cell).
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "12,000", "r1c2"),
        propose: (md) => [{ paragraph: nameHolding(md, "12,000"), text: "12,500 tonnes" }],
      }),
    );
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "Pier", "r1c3"),
        propose: (md) => [{ paragraph: nameHolding(md, "East"), text: "East \\| Quay" }],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "12,000", "r1c2"),
        propose: (md) => [{ paragraph: nameHolding(md, "9,500"), text: "9,900 tonnes" }],
      }),
    );

    // 2. Pipe-table rewrite to the table's ¶T that only changes the selected cell applies; changing another cell waits.
    const tableName = (md: string) =>
      md
        .split("\n")
        .find((line) => /^¶\d+$/.test(line.trim()))
        ?.trim() ?? "¶1";
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "12,000 tonnes", "r1c2"),
        propose: (md) => [
          {
            paragraph: tableName(md),
            text: [
              "| Vessel | Tonnage | Notes |",
              "| --- | --- | --- |",
              "| Atlas | 12,500 tonnes | East \\| Pier |",
              "| Borealis | 9,500 tonnes | West berth |",
            ].join("\n"),
          },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "12,000 tonnes", "r1c2"),
        propose: (md) => [
          {
            paragraph: tableName(md),
            text: [
              "| Vessel | Tonnage | Notes |",
              "| --- | --- | --- |",
              "| Atlas | 12,500 tonnes | East \\| Pier |",
              "| Borealis | 9,900 tonnes | West berth |",
            ].join("\n"),
          },
        ],
      }),
    );

    // 3. Several cells of a row (CellSelection): inside applies, unselected cell waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => cellSelection(b, "r1c1", "r1c2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "Atlas"), text: "Atlas II" },
          { paragraph: nameHolding(md, "12,000"), text: "13,000 tonnes" },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => cellSelection(b, "r1c1", "r1c2"),
        propose: (md) => [{ paragraph: nameHolding(md, "West berth"), text: "South berth" }],
      }),
    );

    // 4. Column CellSelection (r1c2 + r2c2): r2c1 in between is unselected and waits!
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => cellSelection(b, "r1c2", "r2c2"),
        propose: (md) => [
          { paragraph: nameHolding(md, "12,000"), text: "12,100 tonnes" },
          { paragraph: nameHolding(md, "9,500"), text: "9,600 tonnes" },
        ],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => cellSelection(b, "r1c2", "r2c2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Borealis"), text: "Borealis II" }],
      }),
    );

    // 5. Header cell: inside applies, body cell waits.
    assertAppliedAndUndone(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "Tonnage", "h2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Tonnage"), text: "Gross tonnage" }],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: tableBlocks,
        select: (b) => textSelection(b, "Tonnage", "h2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Atlas"), text: "Atlas II" }],
      }),
    );
  });

  // protects=edge Citations, identical-neighbour items, closed folded Answers, removed items (whole vs half), and added items between selected ones follow ADR-0034; fails_when=a dropped edge Citation, unselected duplicate neighbour, folded Answer, partial removal, or added item applies without waiting
  it("handles edge Citations, identical neighbours, folded Answers, removals, and additions between items", async () => {
    // 1. Item with a Citation at the edge of the selection: keeping applies, dropping waits.
    const citedBlocks: JSONContent[] = [
      {
        type: "bulletList",
        attrs: { id: "cited-list" },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "ci-1" },
                content: [
                  { type: "text", text: "Fares rose in April." },
                  {
                    type: "citation",
                    attrs: {
                      passageId: "p-fares",
                      documentId: "d-fares",
                      documentName: "Report",
                      contentHash: "h-fares",
                      quote: "Fares rose in April.",
                      check: "found",
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    assertAppliedAndUndone(
      await runAsk({
        blocks: citedBlocks,
        select: (b) => textSelection(b, "April", "ci-1"),
        propose: (md) => {
          const line = md.split("\n").find((l) => l.includes("April")) ?? "";
          const token = line.match(/\[kept:\d+\]/)?.[0] ?? "";
          expect(token).not.toBe("");
          return [{ paragraph: nameHolding(md, "April"), text: `- Fares rose in May.${token}` }];
        },
      }),
    );
    assertWaits(
      await runAsk({
        blocks: citedBlocks,
        select: (b) => textSelection(b, "April", "ci-1"),
        propose: (md) => [{ paragraph: nameHolding(md, "April"), text: "- Fares rose in May." }],
      }),
    );

    // 2. Identical-neighbour items: editing selected second item applies, editing identical first item waits.
    const dupBlocks: JSONContent[] = [
      {
        type: "bulletList",
        attrs: { id: "dup-list" },
        content: [li("dup-1", "Same line"), li("dup-2", "Same line"), li("dup-3", "Same line")],
      },
    ];
    assertAppliedAndUndone(
      await runAsk({
        blocks: dupBlocks,
        select: (b) => textSelection(b, "Same line", "dup-2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Same line", 1), text: "- Updated middle" }],
      }),
    );
    assertWaits(
      await runAsk({
        blocks: dupBlocks,
        select: (b) => textSelection(b, "Same line", "dup-2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Same line", 0), text: "- Updated first" }],
      }),
    );

    // 3. Removed item: selected whole applies (and Undo restores); half-selected waits.
    const removeBlocks: JSONContent[] = [
      {
        type: "bulletList",
        attrs: { id: "rm-list" },
        content: [
          li("rm-1", "Keep first item"),
          li("rm-2", "Drop middle item"),
          li("rm-3", "Keep last item"),
        ],
      },
    ];
    assertAppliedAndUndone(
      await runAsk({
        blocks: removeBlocks,
        select: (b) => textSelection(b, "Drop middle item", "rm-2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Drop middle"), remove: true }],
      }),
    );
    assertWaitsDropping(
      await runAsk({
        blocks: removeBlocks,
        select: (b) => textSelection(b, "middle item", "rm-2"),
        propose: (md) => [{ paragraph: nameHolding(md, "Drop middle"), remove: true }],
      }),
      "Drop",
    );

    // 4. Item added between two selected items still waits (as a new paragraph does).
    assertWaits(
      await runAsk({
        blocks: removeBlocks,
        select: (b) => textSelection(b, "Keep first item", "rm-1", "Drop middle item", "rm-2"),
        propose: (md) => [
          { paragraph: `${nameHolding(md, "Keep first")}+`, text: "- Inserted between" },
        ],
      }),
    );

    // 5. Closed/folded Question+Answer: dragging from above to below excludes folded Answer -> editing it waits.
    const foldBlocks: JSONContent[] = [
      p("above-fold", "Before closed answer."),
      { type: "question", attrs: { id: "q-closed" }, content: [{ type: "text", text: "Folded?" }] },
      {
        type: "answer",
        attrs: { id: "a-closed", questionId: "q-closed", status: "done" },
        content: [p("hidden-ans", "Secret folded line.")],
      },
      p("below-fold", "After closed answer."),
    ];
    assertWaits(
      await runAsk({
        blocks: foldBlocks,
        select: (b) => {
          const base = editorStateOf(b, true);
          const folded = base.apply(foldToggled(base.tr, "q-closed"));
          const from = spanOf(folded, "Before", "above-fold").from;
          const to = spanOf(folded, "answer.", "below-fold").to;
          const sel = selectedForRequest(
            folded.apply(folded.tr.setSelection(TextSelection.create(folded.doc, from, to))),
          );
          if (!sel) throw new Error("Expected selection.");
          return sel;
        },
        propose: (md) => [
          { paragraph: nameHolding(md, "Secret folded"), text: "Changed while closed." },
        ],
      }),
    );
  });

  // protects=legacy top-level container blockId stored before #4921 still waits in askInNote (same as before) and still centers long-note windows alongside new inner blockIds; fails_when=legacy container blockId crashes or breaks
  it("keeps backward compatibility with a legacy top-level container blockId", async () => {
    const blocks: JSONContent[] = [
      {
        type: "bulletList",
        attrs: { id: "legacy-list" },
        content: [li("leg-1", "First legacy item"), li("leg-2", "Second legacy item")],
      },
    ];
    assertWaits(
      await runAsk({
        blocks,
        select: () => ({
          quote: "First legacy item",
          selection: [{ blockId: "legacy-list", before: "", after: "Second legacy item" }],
        }),
        propose: (md) => [
          { paragraph: nameHolding(md, "First legacy"), text: "- Updated legacy item" },
        ],
      }),
    );
  });
});
