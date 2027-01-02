/**
 * Connected AI edit tests for swapped inline pieces across multiple Blocks (list items, headings,
 * quotations) in English and Chinese:
 * - Swapped Word fields across list items, headings, and quotations
 * - Duplicate displayed labels placed one per item (distinct instructions kept in order)
 * - Single old label echoed twice in new Blocks (one real field, second stays plain text)
 * - Three pieces in reversed order (including prefix-overlapping labels and a bookmark pair)
 * - Swapped inline picture(s) and Word equation
 * - Omitted piece kept in the Note and reported in `stayed`
 * - Footnote marker kept across swapped items, and omitted footnote deleted without `stayed`
 * Every case checks Accept, Reject, one-step Undo (`undoAgentChange`), and the exported `.docx`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { inspectPackage } from "../../eval/word/corpus";
import { FOOTNOTE_NODE, PROPOSAL_ATTRIBUTE, WORD_ATOM_NODE } from "../../src/core/api";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { parseXml, walk } from "../../src/core/documents/formats/xml";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { readWordAtom, wordAtomText } from "../../src/shared/wordFiles";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createSourceFolder } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { boundEditor } from "../helpers/editor";
import { replyingModel } from "../helpers/models";
import { packageFaults } from "../helpers/sentPackage";
import {
  field,
  NUMBERING,
  note,
  noteMark,
  PNG,
  paragraph,
  picture,
  run,
  wordFile,
} from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface ToolAnswer {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const ATOM_EQUATION =
  "<m:oMath><m:phant><m:e><m:r><m:t>E=mc2</m:t></m:r></m:e></m:phant></m:oMath>";
const ATOM_EQUATION_ZH =
  "<m:oMath><m:phant><m:e><m:r><m:t>Q=cmΔt</m:t></m:r></m:e></m:phant></m:oMath>";

const ANCHOR_PARAGRAPHS = [
  paragraph(
    "Alpha harbour authority overview paragraph with substantial User text covering northern channels, pilot schedules, and seasonal maintenance windows.",
  ),
  paragraph(
    "Beta vessel operator manifest policy paragraph with additional User notes explaining deep berth allocation and customs clearance rules.",
  ),
  paragraph(
    "Gamma meteorological office bulletin paragraph recording barometric pressure, offshore gusts, and autumn swell observations.",
  ),
];

function collectNodes(root: Y.XmlFragment | Y.XmlElement, name: string): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  const walkY = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === name) out.push(child);
        walkY(child);
      } else if (child instanceof Y.XmlText) {
        for (const op of child.toDelta() as { insert?: unknown }[]) {
          if (op.insert instanceof Y.XmlElement) {
            if (op.insert.nodeName === name) out.push(op.insert);
            walkY(op.insert);
          }
        }
      }
    }
  };
  walkY(root);
  return out;
}

function wordAtomsIn(doc: Y.Doc) {
  return collectNodes(doc.getXmlFragment("blocks"), WORD_ATOM_NODE).map((element) => {
    const atom = readWordAtom(element.getAttributes() as Record<string, unknown>);
    return { element, text: wordAtomText(atom), kind: atom.kind, source: atom.source ?? "" };
  });
}

function hasProposalMark(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node)) return node.some(hasProposalMark);
  const rec = node as Record<string, unknown>;
  const attrs = rec.attrs as Record<string, unknown> | undefined;
  if (attrs && attrs[PROPOSAL_ATTRIBUTE] != null) return true;
  if (rec.type === "proposalAdd" || rec.type === "proposalRemove") return true;
  return Object.values(rec).some(hasProposalMark);
}

interface ExportAudit {
  problems: string[];
  docXml: string;
  fields: { instr: string; display: string }[];
  bookmarks: string[];
  oMath: number;
  drawings: number;
  footnotes: number;
}

async function auditWordExport(bytes: Uint8Array, label: string): Promise<ExportAudit> {
  const problems: string[] = [];
  const report = await inspectPackage(bytes);
  for (const p of report.problems) problems.push(`[inspectPackage ${label}] ${p}`);
  const parts = unzip(Buffer.from(bytes));
  for (const f of packageFaults(parts)) problems.push(`[packageFaults ${label}] ${f}`);

  const docXml = parts.get("word/document.xml")?.toString("utf8") ?? "";
  const root = parseXml(docXml);
  const bmStarts = new Map<string, number[]>();
  const bmEnds = new Map<string, number[]>();
  const fields: { instr: string; display: string }[] = [];
  let inField = false;
  let afterSep = false;
  let instr = "";
  let display = "";
  let oMath = 0;
  let drawings = 0;
  let footnotes = 0;
  let order = 0;

  for (const el of walk(root)) {
    order += 1;
    if (el.name === "w:bookmarkStart" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      bmStarts.set(id, [...(bmStarts.get(id) ?? []), order]);
    } else if (el.name === "w:bookmarkEnd" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      bmEnds.set(id, [...(bmEnds.get(id) ?? []), order]);
    } else if (el.name === "w:fldChar") {
      const kind = el.attrs["w:fldCharType"];
      if (kind === "begin") {
        inField = true;
        afterSep = false;
        instr = "";
        display = "";
      } else if (kind === "separate" && inField) {
        afterSep = true;
      } else if (kind === "end" && inField) {
        fields.push({ instr: instr.trim(), display });
        inField = false;
        afterSep = false;
      }
    } else if (el.name === "w:instrText" && inField && !afterSep) {
      instr += el.children.map((c) => (typeof c === "string" ? c : "")).join("");
    } else if (el.name === "w:t" && inField && afterSep) {
      display += el.children.map((c) => (typeof c === "string" ? c : "")).join("");
    } else if (el.name === "m:oMath") {
      oMath += 1;
    } else if (el.name === "w:drawing") {
      drawings += 1;
    } else if (el.name === "w:footnoteReference") {
      footnotes += 1;
    }
  }

  for (const id of new Set([...bmStarts.keys(), ...bmEnds.keys()])) {
    const starts = bmStarts.get(id) ?? [];
    const ends = bmEnds.get(id) ?? [];
    if (starts.length !== 1 || ends.length !== 1) {
      problems.push(`[${label}] bookmark ${id}: starts=${starts.length}, ends=${ends.length}`);
    } else if ((starts[0] ?? 0) >= (ends[0] ?? 0)) {
      problems.push(`[${label}] bookmark ${id}: reversed (${starts[0]} >= ${ends[0]})`);
    }
  }

  const pkg = await openWordPackage(bytes);
  await readWordDocument(pkg, await reviewOf(pkg), new Set(), false);
  return {
    problems,
    docXml,
    fields,
    bookmarks: [...bmStarts.keys()],
    oMath,
    drawings,
    footnotes,
  };
}

function blockTextsOf(doc: Y.Doc): string[] {
  const out: string[] = [];
  const labelOf = (el: Y.XmlElement): string => {
    if (el.nodeName === WORD_ATOM_NODE) {
      const atom = readWordAtom(el.getAttributes() as Record<string, unknown>);
      const shown = wordAtomText(atom);
      return shown === "" ? "" : `{${shown}}`;
    }
    if (el.nodeName === "image") return `[img:${String(el.getAttribute("alt") ?? "")}]`;
    if (el.nodeName === FOOTNOTE_NODE) return "[fn]";
    return "";
  };
  const visit = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "paragraph" || child.nodeName === "heading") {
        let text = "";
        for (const inner of child.toArray()) {
          if (inner instanceof Y.XmlElement) {
            text += labelOf(inner);
          } else if (inner instanceof Y.XmlText) {
            for (const op of inner.toDelta() as { insert?: unknown }[]) {
              if (typeof op.insert === "string") text += op.insert;
              else if (op.insert instanceof Y.XmlElement) text += labelOf(op.insert);
            }
          }
        }
        out.push(text);
      } else {
        visit(child);
      }
    }
  };
  visit(doc.getXmlFragment("blocks"));
  return out;
}

async function withAgent<T>(
  fn: (ctx: {
    core: Awaited<ReturnType<typeof startAgentsCore>>["core"];
    sources: string;
    coastId: string;
    agent: Awaited<ReturnType<typeof connectLegacyAgent>>;
    steps: string[];
  }) => Promise<T>,
): Promise<T> {
  const { core } = await startAgentsCore(replyingModel());
  const sources = await createSourceFolder();
  const coast = await core.createLibraryGroup({ name: "SwapCoast", description: "Swapped blocks" });
  await core.setAgentsEnabled(true);
  const agent = await connectLegacyAgent(
    (await core.connectAgent({ name: "SwapAgent", folderIds: [coast.id], propose: true })).launch,
  );
  const steps: string[] = [];
  core.on("agents.noteChanged", (ev) => {
    if (ev.kind === "changed" && ev.step) steps.push(ev.step);
  });
  try {
    return await fn({ core, sources, coastId: coast.id, agent, steps });
  } finally {
    await agent.close();
    core.close();
  }
}

interface SwapCase {
  name: string;
  body: string;
  media?: Parameters<typeof wordFile>[0]["media"];
  footnotes?: string;
  replacement: string;
  expectedStayed?: string;
  assertAccepted: (ctx: {
    blocks: string[];
    atoms: ReturnType<typeof wordAtomsIn>;
    images: Y.XmlElement[];
    footnotes: Y.XmlElement[];
    exported: ExportAudit;
  }) => void;
}

async function runSwapCase(
  ctx: Parameters<Parameters<typeof withAgent>[0]>[0],
  tc: SwapCase,
): Promise<void> {
  const { core, sources, coastId, agent, steps } = ctx;
  const makeDocx = (withAnchors: boolean) =>
    wordFile({
      body: withAnchors
        ? [ANCHOR_PARAGRAPHS[0], tc.body, ...ANCHOR_PARAGRAPHS.slice(1)].join("")
        : tc.body,
      numbering: NUMBERING,
      ...(tc.media && { media: tc.media }),
      ...(tc.footnotes && { footnotes: tc.footnotes }),
    });

  // 1. Waiting change (whole Note rewritten): check Reject, Accept, and exported Word file.
  const waiting = await importWordBytes(core, sources, makeDocx(false), {
    name: `${tc.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.docx`,
    origin: "own",
    addOriginal: false,
  });
  await core.moveToFolder({ mindIds: [waiting.mindId], folderId: coastId });
  const editor = boundEditor(waiting.client, [ProposalReview]);
  await waiting.client.settled();

  const beforeJson = JSON.stringify(editor.getJSON());
  const read = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId: waiting.mindId, named: true },
  })) as ToolAnswer;

  const prop = (await agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId: waiting.mindId,
      version: String(read.structuredContent?.version ?? ""),
      changes: [{ paragraph: "¶1", text: tc.replacement }],
    },
  })) as ToolAnswer;
  await waiting.client.settled();

  expect(
    prop.isError ?? false,
    `${tc.name}: ${JSON.stringify(prop.content)} | read=${JSON.stringify(read.structuredContent?.markdown)}`,
  ).toBe(false);
  expect(prop.structuredContent?.status, `${tc.name}: waiting status`).toBe("waiting");
  if (tc.expectedStayed) {
    expect(String(prop.structuredContent?.stayed ?? ""), `${tc.name}: stayed`).toContain(
      tc.expectedStayed,
    );
  } else {
    expect(prop.structuredContent?.stayed, `${tc.name}: no stayed`).toBeUndefined();
  }

  resolveInEditor(editor, "all", "reject");
  await waiting.client.settled();
  expect(JSON.stringify(editor.getJSON()), `${tc.name}: Reject restores before`).toBe(beforeJson);
  expect(hasProposalMark(editor.getJSON()), `${tc.name}: Reject clean`).toBe(false);

  editor.commands.undo();
  await waiting.client.settled();
  resolveInEditor(editor, "all", "accept");
  await waiting.client.settled();
  expect(hasProposalMark(editor.getJSON()), `${tc.name}: Accept clean`).toBe(false);

  const exported = await auditWordExport(
    (await core.exportMind(waiting.mindId, { format: "docx" })).data,
    tc.name,
  );
  expect(exported.problems, `${tc.name}: Word export`).toEqual([]);

  tc.assertAccepted({
    blocks: blockTextsOf(waiting.client.doc),
    atoms: wordAtomsIn(waiting.client.doc),
    images: collectNodes(waiting.client.doc.getXmlFragment("blocks"), "image"),
    footnotes: collectNodes(waiting.client.doc.getXmlFragment("blocks"), FOOTNOTE_NODE),
    exported,
  });

  editor.destroy();
  waiting.client.doc.destroy();
  await core.closeMind(waiting.mindId);

  // 2. Direct apply (small share of a larger Note): verify one-step Undo and Redo.
  const direct = await importWordBytes(core, sources, makeDocx(true), {
    name: `${tc.name.replace(/[^a-zA-Z0-9_-]/g, "_")}_undo.docx`,
    origin: "own",
    addOriginal: false,
  });
  await core.moveToFolder({ mindIds: [direct.mindId], folderId: coastId });
  const directEditor = boundEditor(direct.client, [ProposalReview]);
  await direct.client.settled();
  const directBefore = JSON.stringify(directEditor.getJSON());
  const directRead = (await agent.callTool({
    name: "read_mind",
    arguments: { mindId: direct.mindId, named: true },
  })) as ToolAnswer;
  const beforeSteps = steps.length;
  const directProp = (await agent.callTool({
    name: "propose_changes",
    arguments: {
      mindId: direct.mindId,
      version: String(directRead.structuredContent?.version ?? ""),
      changes: [{ paragraph: "¶2", text: tc.replacement }],
    },
  })) as ToolAnswer;
  await direct.client.settled();
  expect(directProp.isError ?? false, `${tc.name}: direct apply`).toBe(false);
  expect(directProp.structuredContent?.status, `${tc.name}: applied status`).toBe("applied");
  const directAfter = JSON.stringify(directEditor.getJSON());
  expect(directAfter, `${tc.name}: applied changed`).not.toBe(directBefore);
  const stepId = steps.length > beforeSteps ? steps.at(-1) : undefined;
  expect(stepId, `${tc.name}: step id`).toBeTruthy();
  expect(await core.undoAgentChange(stepId ?? ""), `${tc.name}: one Undo`).toBe("done");
  await direct.client.settled();
  expect(JSON.stringify(directEditor.getJSON()), `${tc.name}: one Undo restores before`).toBe(
    directBefore,
  );
  expect(await core.redoAgentChange(stepId ?? ""), `${tc.name}: one Redo`).toBe("done");
  await direct.client.settled();
  expect(JSON.stringify(directEditor.getJSON()), `${tc.name}: one Redo restores after`).toBe(
    directAfter,
  );

  directEditor.destroy();
  direct.client.doc.destroy();
  await core.closeMind(direct.mindId);
}

describe("Swapped inline pieces across multiple Blocks through propose_changes", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  it("swaps fields across list items, headings, and quotations in English and Chinese", async () => {
    await withAgent(async (ctx) => {
      const enBody = paragraph(
        `${run("See ")}${field("REF c74", "Clause 7.4")}${run(" before ")}${field("REF c91", "Clause 9.1")}${run(" for the cost of heating.")}`,
      );
      const zhBody = paragraph(
        `${run("参见")}${field("REF zh7", "第七条")}${run("和")}${field("REF zh9", "第九条")}${run("关于供暖费用的约定。")}`,
      );

      const cases: SwapCase[] = [
        {
          name: "en-list-swap",
          body: enBody,
          replacement:
            "- Clause 9.1: review after three years.\n- Clause 7.4: shared heating costs.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual([
              "{Clause 9.1}: review after three years.",
              "{Clause 7.4}: shared heating costs.",
            ]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 9.1", "Clause 7.4"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 9.1", "Clause 7.4"]);
          },
        },
        {
          name: "en-headings-swap",
          body: enBody,
          replacement: "## Clause 9.1 review\n\n## Clause 7.4 heating costs",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{Clause 9.1} review", "{Clause 7.4} heating costs"]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 9.1", "Clause 7.4"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 9.1", "Clause 7.4"]);
          },
        },
        {
          name: "en-blockquote-swap",
          body: enBody,
          replacement: "> Clause 9.1 applies first.\n>\n> Clause 7.4 governs shared heating.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual([
              "{Clause 9.1} applies first.",
              "{Clause 7.4} governs shared heating.",
            ]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 9.1", "Clause 7.4"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 9.1", "Clause 7.4"]);
          },
        },
        {
          name: "zh-list-swap",
          body: zhBody,
          replacement: "- 第九条：三年届满后复核。\n- 第七条：双方分摊供暖费用。",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第九条}：三年届满后复核。", "{第七条}：双方分摊供暖费用。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["第九条", "第七条"]);
          },
        },
        {
          name: "zh-headings-swap",
          body: zhBody,
          replacement: "## 第九条复核\n\n## 第七条分摊",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第九条}复核", "{第七条}分摊"]);
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["第九条", "第七条"]);
          },
        },
        {
          name: "zh-blockquote-swap",
          body: zhBody,
          replacement: "> 第九条先行适用。\n>\n> 第七条随后执行。",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第九条}先行适用。", "{第七条}随后执行。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["第九条", "第七条"]);
          },
        },
      ];

      for (const tc of cases) await runSwapCase(ctx, tc);
    });
  }, 60_000);

  it("handles duplicate labels, single old label echoed twice, and three reversed pieces with bookmarks", async () => {
    await withAgent(async (ctx) => {
      const cases: SwapCase[] = [
        {
          name: "en-duplicate-label-one-per-item",
          body: paragraph(
            `${field("REF rent", "Clause 7.4")}${run(" sets rent and ")}${field("REF repairs", "Clause 7.4")}${run(" sets repairs.")}`,
          ),
          replacement: "- Clause 7.4 sets rent.\n- Clause 7.4 sets repairs.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{Clause 7.4} sets rent.", "{Clause 7.4} sets repairs."]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 7.4", "Clause 7.4"]);
            expect(exported.fields.map((f) => f.instr)).toEqual(["REF rent", "REF repairs"]);
          },
        },
        {
          name: "zh-duplicate-label-one-per-item",
          body: paragraph(
            `${field("REF zh_rent", "第七条")}${run("约定租金，")}${field("REF zh_repairs", "第七条")}${run("约定维修。")}`,
          ),
          replacement: "- 第七条约定租金。\n- 第七条约定维修。",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第七条}约定租金。", "{第七条}约定维修。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第七条", "第七条"]);
            expect(exported.fields.map((f) => f.instr)).toEqual(["REF zh_rent", "REF zh_repairs"]);
          },
        },
        {
          name: "en-old-once-new-twice",
          body: paragraph(`${run("See ")}${field("REF rent", "Clause 7.4")}${run(" for rent.")}`),
          replacement: "- Clause 7.4 sets rent.\n- Also see Clause 7.4 for late fees.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual([
              "{Clause 7.4} sets rent.",
              "Also see Clause 7.4 for late fees.",
            ]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 7.4"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 7.4"]);
          },
        },
        {
          name: "zh-old-once-new-twice",
          body: paragraph(`${run("参见")}${field("REF zh_rent", "第七条")}${run("约定租金。")}`),
          replacement: "- 第七条约定租金。\n- 另见第七条违约金说明。",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第七条}约定租金。", "另见第七条违约金说明。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第七条"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["第七条"]);
          },
        },
        {
          name: "en-three-reversed-with-prefix-and-bookmark",
          body: paragraph(
            `${run("Order: ")}<w:bookmarkStart w:id="10" w:name="bm_first"/>${field("REF c7", "Clause 7")}<w:bookmarkEnd w:id="10"/>${run(", ")}${field("REF c74", "Clause 7.4")}${run(", and ")}${field("REF c91", "Clause 9.1")}${run(".")}`,
          ),
          replacement: "- Clause 9.1 first.\n- Clause 7.4 second.\n- Clause 7 third.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual([
              "{Clause 9.1} first.",
              "{Clause 7.4} second.",
              "{Clause 7} third.",
            ]);
            expect(atoms.filter((a) => a.kind === "field").map((a) => a.text)).toEqual([
              "Clause 9.1",
              "Clause 7.4",
              "Clause 7",
            ]);
            expect(exported.fields.map((f) => f.display)).toEqual([
              "Clause 9.1",
              "Clause 7.4",
              "Clause 7",
            ]);
            expect(exported.bookmarks).toEqual(["10"]);
          },
        },
        {
          name: "en-short-number-not-embedded-in-year",
          body: paragraph(
            `${run("Under ")}${field("REF c7", "Clause 7")}${run(" see note ")}${field("REF n2", "2")}${run(" at rate ")}${field("REF n5", "5")}${run("kg.")}`,
          ),
          replacement: "- In 2025 Clause 7 applies at rate 5kg.\n- See note 2.",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["In 2025 {Clause 7} applies at rate {5}kg.", "See note {2}."]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 7", "5", "2"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 7", "5", "2"]);
          },
        },
        {
          name: "en-duplicate-label-order-across-moved-anchor",
          body: paragraph(
            `${field("REF c101", "Clause 10.1")}${run(" anchors ")}${field("REF rent", "Clause 7")}${run(" and ")}${field("REF repairs", "Clause 7")}${run(".")}`,
          ),
          replacement: "- Clause 7 rent.\n- Clause 10.1 anchor.\n- Clause 7 repairs.",
          assertAccepted: ({ blocks, exported }) => {
            expect(blocks).toEqual([
              "{Clause 7} rent.",
              "{Clause 10.1} anchor.",
              "{Clause 7} repairs.",
            ]);
            expect(exported.fields.map((f) => f.instr)).toEqual([
              "REF rent",
              "REF c101",
              "REF repairs",
            ]);
          },
        },
        {
          name: "en-leading-bookmark-table-then-heading",
          body: paragraph(
            `<w:bookmarkStart w:id="10" w:name="bm_lead"/>${field("REF cA", "Clause A")}<w:bookmarkEnd w:id="10"/>${run(" and ")}${field("REF cB", "Clause B")}${run(".")}`,
          ),
          replacement: "| Ref |\n| --- |\n| Clause B |\n\n## Clause A",
          assertAccepted: ({ atoms, exported }) => {
            expect(atoms.filter((a) => a.kind === "field").map((a) => a.text)).toEqual([
              "Clause B",
              "Clause A",
            ]);
            expect(exported.docXml).toContain("Clause B");
            expect(exported.fields.map((f) => f.display)).toContain("Clause A");
            expect(exported.bookmarks).toEqual(["10"]);
          },
        },
        {
          name: "zh-three-reversed",
          body: paragraph(
            `${run("顺序：")}${field("REF zh7", "第七条")}${run("、")}${field("REF zh71", "第七条第一款")}${run("及")}${field("REF zh9", "第九条")}${run("。")}`,
          ),
          replacement: "- 第九条在先。\n- 第七条第一款居中。\n- 第七条在后。",
          assertAccepted: ({ blocks, atoms, exported }) => {
            expect(blocks).toEqual(["{第九条}在先。", "{第七条第一款}居中。", "{第七条}在后。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条第一款", "第七条"]);
            expect(exported.fields.map((f) => f.display)).toEqual([
              "第九条",
              "第七条第一款",
              "第七条",
            ]);
          },
        },
      ];

      for (const tc of cases) await runSwapCase(ctx, tc);
    });
  }, 60_000);

  it("swaps pictures and equations, keeps omitted pieces with stayed, and handles footnotes", async () => {
    await withAgent(async (ctx) => {
      const cases: SwapCase[] = [
        {
          name: "en-picture-and-equation-swapped",
          body: paragraph(
            `${run("Plan ")}${picture("rIdImg1", "Roof plan")}${run(" and formula ")}${ATOM_EQUATION}${run(" with ")}${picture("rIdImg2", "Pipe layout").replace('id="1"', 'id="2"')}${run(".")}`,
          ),
          media: {
            rIdImg1: { name: "media/image1.png", data: PNG },
            rIdImg2: { name: "media/image2.png", data: PNG },
          },
          replacement:
            "- Formula E=mc2 applies.\n- Layout ![Pipe layout](picture-in-note) below.\n- Plan ![Roof plan](picture-in-note) last.",
          assertAccepted: ({ blocks, atoms, images, exported }) => {
            expect(blocks).toEqual([
              "Formula {E=mc2} applies.",
              "Layout [img:Pipe layout] below.",
              "Plan [img:Roof plan] last.",
            ]);
            expect(atoms.map((a) => a.kind)).toEqual(["equation"]);
            expect(images).toHaveLength(2);
            expect(exported.oMath).toBe(1);
            expect(exported.drawings).toBe(2);
          },
        },
        {
          name: "zh-picture-and-equation-swapped",
          body: paragraph(
            `${run("屋顶图")}${picture("rIdImg1", "屋顶平面图")}${run("与公式")}${ATOM_EQUATION_ZH}${run("。")}`,
          ),
          media: { rIdImg1: { name: "media/image1.png", data: PNG } },
          replacement: "- 公式 Q=cmΔt 如下。\n- 图示 ![屋顶平面图](picture-in-note) 附后。",
          assertAccepted: ({ blocks, atoms, images, exported }) => {
            expect(blocks).toEqual(["公式 {Q=cmΔt} 如下。", "图示 [img:屋顶平面图] 附后。"]);
            expect(atoms.map((a) => a.kind)).toEqual(["equation"]);
            expect(images).toHaveLength(1);
            expect(exported.oMath).toBe(1);
            expect(exported.drawings).toBe(1);
          },
        },
        {
          name: "en-omitted-piece-stays-and-reports",
          body: paragraph(
            `${run("See ")}${field("REF c74", "Clause 7.4")}${run(", ")}${field("REF c91", "Clause 9.1")}${run(", and ")}${field("REF c12", "Clause 12.0")}${run(".")}`,
          ),
          replacement: "- Clause 9.1 first.\n- Clause 7.4 second.",
          expectedStayed: "Clause 12.0",
          assertAccepted: ({ atoms, exported }) => {
            expect(atoms.map((a) => a.text)).toEqual(["Clause 9.1", "Clause 7.4", "Clause 12.0"]);
            expect(exported.fields.map((f) => f.display)).toEqual([
              "Clause 9.1",
              "Clause 7.4",
              "Clause 12.0",
            ]);
          },
        },
        {
          name: "zh-omitted-piece-stays-and-reports",
          body: paragraph(
            `${run("参见")}${field("REF zh7", "第七条")}${run("、")}${field("REF zh9", "第九条")}${run("及")}${field("REF zh12", "第十二条")}${run("。")}`,
          ),
          replacement: "- 第九条在先。\n- 第七条在后。",
          expectedStayed: "第十二条",
          assertAccepted: ({ atoms, exported }) => {
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条", "第十二条"]);
            expect(exported.fields.map((f) => f.display)).toEqual(["第九条", "第七条", "第十二条"]);
          },
        },
        {
          name: "en-footnote-kept-with-swapped-fields",
          body: paragraph(
            `${run("See ")}${field("REF c74", "Clause 7.4")}${noteMark("footnote", 1)}${run(" and ")}${field("REF c91", "Clause 9.1")}${run(".")}`,
          ),
          footnotes: note("footnote", 1, ["Heating schedule appendix."]),
          replacement: "- Clause 9.1[note:1] reviewed first.\n- Clause 7.4 covers shared costs.",
          assertAccepted: ({ blocks, atoms, footnotes, exported }) => {
            expect(blocks).toEqual([
              "{Clause 9.1}[fn] reviewed first.",
              "{Clause 7.4} covers shared costs.",
            ]);
            expect(atoms.map((a) => a.text)).toEqual(["Clause 9.1", "Clause 7.4"]);
            expect(footnotes).toHaveLength(1);
            expect(exported.fields.map((f) => f.display)).toEqual(["Clause 9.1", "Clause 7.4"]);
            expect(exported.footnotes).toBe(1);
          },
        },
        {
          name: "zh-footnote-omitted-deletes-without-stayed",
          body: paragraph(
            `${run("参见")}${field("REF zh7", "第七条")}${noteMark("footnote", 1)}${run("及")}${field("REF zh9", "第九条")}${run("。")}`,
          ),
          footnotes: note("footnote", 1, ["附注说明。"]),
          replacement: "- 第九条先行适用。\n- 第七条随后适用。",
          assertAccepted: ({ blocks, atoms, footnotes, exported }) => {
            expect(blocks).toEqual(["{第九条}先行适用。", "{第七条}随后适用。"]);
            expect(atoms.map((a) => a.text)).toEqual(["第九条", "第七条"]);
            expect(footnotes).toHaveLength(0);
            expect(exported.fields.map((f) => f.display)).toEqual(["第九条", "第七条"]);
            expect(exported.footnotes).toBe(0);
          },
        },
      ];

      for (const tc of cases) await runSwapCase(ctx, tc);
    });
  }, 60_000);
});
