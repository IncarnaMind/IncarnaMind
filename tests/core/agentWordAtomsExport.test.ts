/**
 * Real imported `.docx` round-trip tests for connected AI edits turning a paragraph holding
 * Word pieces (nested & cross-paragraph bookmark pairs, field, equation, content control,
 * comment range, footnote, inline/floating pictures, text box) into (a) heading, (b) list of
 * two items, (c) quotation, (d) two paragraphs, and (e) table, plus hand-made quotation,
 * one-step Undo/Redo/reopen, inline echo alignment, Reject footnote handling, and the
 * `stayed` answer field when omitted kept pieces remain in the Note.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { inspectPackage } from "../../eval/word/corpus";
import { alignInlineNodes } from "../../src/core/agents/inlineKeep";
import { restoreReplacedInline } from "../../src/core/agents/replaceInlineKeep";
import { createElement } from "../../src/core/answers/blocks";
import {
  FOOTNOTE_NODE,
  GENERATED_MARK,
  PAGE_BREAK_NODE,
  PROPOSAL_ATTRIBUTE,
  WORD_ATOM_NODE,
} from "../../src/core/api";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { descendants, parseXml, walk } from "../../src/core/documents/formats/xml";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
import { recordedTarget, resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { createSourceFolder } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { boundEditor } from "../helpers/editor";
import { connectToMind } from "../helpers/mindClient";
import { replyingModel } from "../helpers/models";
import { packageFaults } from "../helpers/sentPackage";
import {
  commented,
  field,
  NUMBERING,
  note,
  noteMark,
  PNG,
  paragraph,
  picture,
  run,
  textBox,
  wordFile,
} from "../helpers/word";
import { importWordBytes } from "../helpers/wordMinds";

interface ToolAnswer {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

const UNTOUCHED_BEFORE = "Untouched opening.";
const UNTOUCHED_AFTER = "Untouched closing.";

// `<m:phant>` is kept by docxImport as a real `wordAtom` (`kind: "equation"`).
const ATOM_EQUATION =
  "<m:oMath><m:phant><m:e><m:r><m:t>E=mc2</m:t></m:r></m:e></m:phant></m:oMath>";

function buildRichWordDocx(options: { withAnchors?: boolean } = {}): Buffer {
  const cmt = commented(
    30,
    "Dana",
    "Verify clause wording",
    run(
      "the primary harbour berth operating clause covering vessels, dredging, and winter schedules",
    ),
  );
  const openingPara = paragraph(
    `<w:bookmarkStart w:id="99" w:name="bm_cross"/>${run(UNTOUCHED_BEFORE)}`,
  );
  const targetPara = paragraph(
    `<w:bookmarkStart w:id="10" w:name="bm_outer"/>` +
      `<w:bookmarkStart w:id="11" w:name="bm_inner"/>` +
      `${run("Under ")}` +
      `${field("REF Clause4", "Clause 4.2")}` +
      `${run(" formula ")}` +
      `${ATOM_EQUATION}` +
      `${run(" status ")}` +
      `<w:sdt><w:sdtPr><w:id w:val="200"/><w:alias w:val="Status"/></w:sdtPr><w:sdtContent>${run("Approved")}</w:sdtContent></w:sdt>` +
      `${run(" chart ")}` +
      `${picture("rIdImg1", "Harbour map")}` +
      `${picture("rIdImg2", "Floating diagram", { floating: true }).replace('id="1"', 'id="3"')}` +
      `${textBox(["Side callout box"])}` +
      `${run(" for ")}` +
      `${cmt.inline}` +
      `${noteMark("footnote", 1)}` +
      `${run(" remains binding.")}` +
      `<w:bookmarkEnd w:id="11"/>` +
      `<w:bookmarkEnd w:id="10"/>` +
      `<w:bookmarkEnd w:id="99"/>`,
  );
  const anchors = options.withAnchors
    ? [
        paragraph(
          "Alpha harbour authority overview paragraph with substantial User text covering northern channels, pilot schedules, and seasonal maintenance windows.",
        ),
        paragraph(
          "Beta vessel operator manifest policy paragraph with additional User notes explaining deep berth allocation and customs clearance rules.",
        ),
        paragraph(
          "Gamma meteorological office bulletin paragraph recording barometric pressure, offshore gusts, and autumn swell observations.",
        ),
      ]
    : [];
  return wordFile({
    body: [
      openingPara,
      ...anchors.slice(0, 1),
      targetPara,
      ...anchors.slice(1),
      paragraph(UNTOUCHED_AFTER),
    ].join(""),
    numbering: NUMBERING,
    comments: cmt.comment,
    footnotes: note("footnote", 1, ["Source appendix note."]),
    media: {
      rIdImg1: { name: "media/image1.png", data: PNG },
      rIdImg2: { name: "media/image2.png", data: PNG },
    },
  });
}

interface RangeSummary {
  problems: string[];
  counts: {
    bm10: number;
    bm11: number;
    bm99: number;
    bm10WrapsWords: boolean;
    bm11WrapsWords: boolean;
    bm10NestedOrder: boolean;
    sdt200: number;
    fn1: number;
    fnTotal: number;
    oMath: number;
    fld: number;
    drawings: number;
  };
}

function inspectXmlPieces(xml: string): RangeSummary {
  const problems: string[] = [];
  const root = parseXml(xml);

  const bmStarts = new Map<string, number[]>();
  const bmEnds = new Map<string, number[]>();
  const cmtStarts = new Map<string, number[]>();
  const cmtEnds = new Map<string, number[]>();
  const cmtRefs = new Map<string, number[]>();
  const sdtIds = new Map<string, number>();
  const fnRefs = new Map<string, number>();
  const docPrIds = new Map<string, number>();
  const textPositions: number[] = [];
  let oMath = 0;
  let fld = 0;
  let drawings = 0;

  let order = 0;
  for (const el of walk(root)) {
    order += 1;
    if (el.name === "w:t") {
      textPositions.push(order);
    } else if (el.name === "w:bookmarkStart" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      bmStarts.set(id, [...(bmStarts.get(id) ?? []), order]);
    } else if (el.name === "w:bookmarkEnd" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      bmEnds.set(id, [...(bmEnds.get(id) ?? []), order]);
    } else if (el.name === "w:commentRangeStart" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      cmtStarts.set(id, [...(cmtStarts.get(id) ?? []), order]);
    } else if (el.name === "w:commentRangeEnd" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      cmtEnds.set(id, [...(cmtEnds.get(id) ?? []), order]);
    } else if (el.name === "w:commentReference" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      cmtRefs.set(id, [...(cmtRefs.get(id) ?? []), order]);
    } else if (el.name === "w:sdtPr") {
      for (const idEl of descendants(el, "w:id")) {
        const val = idEl.attrs["w:val"];
        if (val !== undefined) sdtIds.set(val, (sdtIds.get(val) ?? 0) + 1);
      }
    } else if (el.name === "w:footnoteReference" && el.attrs["w:id"] !== undefined) {
      const id = el.attrs["w:id"];
      fnRefs.set(id, (fnRefs.get(id) ?? 0) + 1);
    } else if (el.name === "wp:docPr" && el.attrs.id !== undefined) {
      const id = el.attrs.id;
      docPrIds.set(id, (docPrIds.get(id) ?? 0) + 1);
    } else if (el.name === "m:oMath") {
      oMath += 1;
    } else if (el.name === "w:fldChar" && el.attrs["w:fldCharType"] === "begin") {
      fld += 1;
    } else if (el.name === "w:drawing") {
      drawings += 1;
    }
  }

  for (const id of new Set([...bmStarts.keys(), ...bmEnds.keys()])) {
    const starts = bmStarts.get(id) ?? [];
    const ends = bmEnds.get(id) ?? [];
    if (starts.length !== 1 || ends.length !== 1) {
      problems.push(`bookmark ${id}: starts=${starts.length}, ends=${ends.length}`);
    } else if ((starts[0] ?? 0) >= (ends[0] ?? 0)) {
      problems.push(`bookmark ${id}: reversed (${starts[0]} >= ${ends[0]})`);
    }
  }

  for (const id of new Set([...cmtStarts.keys(), ...cmtEnds.keys(), ...cmtRefs.keys()])) {
    const starts = cmtStarts.get(id) ?? [];
    const ends = cmtEnds.get(id) ?? [];
    const refs = cmtRefs.get(id) ?? [];
    if (starts.length !== 1 || ends.length !== 1 || refs.length !== 1) {
      problems.push(
        `comment ${id}: starts=${starts.length}, ends=${ends.length}, refs=${refs.length}`,
      );
    } else if ((starts[0] ?? 0) >= (ends[0] ?? 0)) {
      problems.push(`comment ${id}: reversed (${starts[0]} >= ${ends[0]})`);
    }
  }

  for (const [val, count] of sdtIds) {
    if (count > 1) problems.push(`sdt w:id="${val}" appears ${count} times`);
  }
  for (const [id, count] of fnRefs) {
    if (count > 1) problems.push(`footnoteReference w:id="${id}" appears ${count} times`);
  }
  for (const [id, count] of docPrIds) {
    if (count > 1) problems.push(`wp:docPr id="${id}" appears ${count} times`);
  }

  const wraps = (starts: number[] | undefined, ends: number[] | undefined) => {
    const s = starts?.[0];
    const e = ends?.[0];
    if (s === undefined || e === undefined || s >= e) return false;
    return textPositions.some((p) => p > s && p < e);
  };

  const s10 = bmStarts.get("10")?.[0];
  const s11 = bmStarts.get("11")?.[0];
  const e11 = bmEnds.get("11")?.[0];
  const e10 = bmEnds.get("10")?.[0];
  const bm10NestedOrder =
    s10 !== undefined &&
    s11 !== undefined &&
    e11 !== undefined &&
    e10 !== undefined &&
    s10 < s11 &&
    s11 < e11 &&
    e11 < e10;

  return {
    problems,
    counts: {
      bm10: bmStarts.get("10")?.length ?? 0,
      bm11: bmStarts.get("11")?.length ?? 0,
      bm99: bmStarts.get("99")?.length ?? 0,
      bm10WrapsWords: wraps(bmStarts.get("10"), bmEnds.get("10")),
      bm11WrapsWords: wraps(bmStarts.get("11"), bmEnds.get("11")),
      bm10NestedOrder,
      sdt200: sdtIds.get("200") ?? 0,
      fn1: fnRefs.get("1") ?? 0,
      fnTotal: [...fnRefs.values()].reduce((sum, n) => sum + n, 0),
      oMath,
      fld,
      drawings,
    },
  };
}

async function verifyExport(bytes: Uint8Array, label: string) {
  const problems: string[] = [];
  const report = await inspectPackage(bytes);
  for (const p of report.problems) problems.push(`[inspectPackage ${label}] ${p}`);
  const parts = unzip(Buffer.from(bytes));
  for (const f of packageFaults(parts)) problems.push(`[packageFaults ${label}] ${f}`);
  const docXml = parts.get("word/document.xml")?.toString("utf8") ?? "";
  const footnotesXml = parts.get("word/footnotes.xml")?.toString("utf8") ?? "";
  const inspected = inspectXmlPieces(docXml);
  for (const r of inspected.problems) problems.push(`[ranges ${label}] ${r}`);
  if (!docXml.includes(UNTOUCHED_BEFORE)) problems.push(`[${label}] lost untouched before`);
  if (!docXml.includes(UNTOUCHED_AFTER)) problems.push(`[${label}] lost untouched after`);
  const pkg = await openWordPackage(bytes);
  await readWordDocument(pkg, await reviewOf(pkg), new Set(), false);
  return { problems, counts: inspected.counts, docXml, footnotesXml };
}

function assertRichExport(
  res: Awaited<ReturnType<typeof verifyExport>>,
  label: string,
  wrapsWords = true,
) {
  expect(res.problems, label).toEqual([]);
  expect(res.counts.bm10, `${label}: bm10`).toBe(1);
  expect(res.counts.bm11, `${label}: bm11`).toBe(1);
  expect(res.counts.bm99, `${label}: bm99`).toBe(1);
  if (wrapsWords) {
    expect(res.counts.bm10WrapsWords, `${label}: bm10 wraps`).toBe(true);
    expect(res.counts.bm11WrapsWords, `${label}: bm11 wraps`).toBe(true);
  }
  expect(res.counts.bm10NestedOrder, `${label}: nested order`).toBe(true);
  expect(res.counts.sdt200, `${label}: sdt`).toBe(1);
  expect(res.counts.fld, `${label}: field`).toBe(1);
  expect(res.counts.oMath, `${label}: equation`).toBe(1);
  expect(res.counts.drawings, `${label}: drawings`).toBe(3);
  expect(res.counts.fnTotal, `${label}: footnote`).toBe(1);
  for (const text of ["Clause 4.2", "Approved", "E=mc2", "Side callout box"]) {
    expect(res.docXml, `${label}: ${text}`).toContain(text);
  }
  expect(res.footnotesXml, `${label}: footnote text`).toContain("Source appendix note.");
}

async function withWordAgent<T>(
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
  const coast = await core.createLibraryGroup({ name: "WordCoast", description: "Word tests" });
  await core.setAgentsEnabled(true);
  const agent = await connectLegacyAgent(
    (await core.connectAgent({ name: "WordAgent", folderIds: [coast.id], propose: true })).launch,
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

describe("Real imported .docx transforms with Word pieces", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  const CASES: readonly { name: string; replacement: string; wrapsWordsInBookmark: boolean }[] = [
    {
      name: "(a) heading",
      replacement: "## Revised harbour clause heading [note:1]",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(b) list of two items echoing pieces",
      replacement: "- First revised Clause 4.2 item [note:1]\n- Second Approved harbour item",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(c) quotation",
      replacement: "> Revised harbour quotation [note:1]",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(d) two paragraphs",
      replacement: "First revised paragraph [note:1].\n\nSecond revised paragraph.",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(e) table",
      replacement: "| Clause | Status |\n| --- | --- |\n| Harbour [note:1] | Open |",
      wrapsWordsInBookmark: false,
    },
  ];

  it("exports valid Word files while waiting, after Refuse, after Accept, and after Undo across (a)-(e), plus one-step Undo/Redo/reopen and hand-quotation", async () => {
    await withWordAgent(async ({ core, sources, coastId, agent, steps }) => {
      const allProblems: string[] = [];
      for (const tc of CASES) {
        const bytes = buildRichWordDocx();
        const { mindId, client } = await importWordBytes(core, sources, bytes, {
          name: `Rich-${tc.name.replace(/[^a-z0-9]/gi, "_")}.docx`,
          origin: "own",
          addOriginal: false,
        });
        await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
        const editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        const targetPara = String(read.structuredContent?.markdown ?? "").match(
          /^(¶\d+)[^\n]*harbour berth/m,
        )?.[1];
        expect(targetPara, tc.name).toBeTruthy();

        const beforeJson = JSON.stringify(editor.getJSON());
        const prop = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: String(read.structuredContent?.version ?? ""),
            changes: [{ paragraph: targetPara, text: tc.replacement }],
          },
        })) as ToolAnswer;
        await client.settled();
        expect(prop.isError ?? false, tc.name).toBe(false);

        // 1. Waiting: default, tracked, and cleanCopy exports all stay valid with unique IDs.
        for (const [tag, opts] of [
          ["default", { format: "docx" as const }],
          ["tracked", { format: "docx" as const, trackChanges: true, cleanCopy: false }],
          ["cleanCopy", { format: "docx" as const, cleanCopy: true }],
        ] as const) {
          const res = await verifyExport(
            (await core.exportMind(mindId, opts)).data,
            `${tc.name}/waiting/${tag}`,
          );
          allProblems.push(...res.problems);
        }

        // 2. Refuse: exact before state + valid export.
        resolveInEditor(editor, "all", "reject");
        await client.settled();
        expect(JSON.stringify(editor.getJSON()), `${tc.name}: Refuse restores before`).toBe(
          beforeJson,
        );
        const refuseRes = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          `${tc.name}/refuse`,
        );
        allProblems.push(...refuseRes.problems);
        expect(refuseRes.counts.bm10NestedOrder, `${tc.name}: Refuse bookmark order`).toBe(true);
        expect(refuseRes.counts.fn1, `${tc.name}: Refuse footnote`).toBe(1);

        // 3. Undo Refuse, then Accept: Note & exported .docx keep every piece, word, and formula.
        editor.commands.undo();
        await client.settled();
        resolveInEditor(editor, "all", "accept");
        await client.settled();

        const acceptedJson = JSON.stringify(editor.getJSON());
        for (const token of [
          "Clause 4.2",
          "Approved",
          "Side callout box",
          "Harbour map",
          "Floating diagram",
          "bm_outer",
          "bm_inner",
          "E=mc2",
        ]) {
          expect(acceptedJson, `${tc.name}: Note keeps ${token}`).toContain(token);
        }

        const acceptRes = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          `${tc.name}/accept`,
        );
        assertRichExport(acceptRes, tc.name, tc.wrapsWordsInBookmark);

        // 4. Undo Accept (1 step) restores valid tracked export.
        editor.commands.undo();
        await client.settled();
        const undoRes = await verifyExport(
          (await core.exportMind(mindId, { format: "docx", trackChanges: true, cleanCopy: false }))
            .data,
          `${tc.name}/undo-accept`,
        );
        allProblems.push(...undoRes.problems);

        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mindId);
      }
      expect(allProblems).toEqual([]);

      // One-step Undo, Redo, and close/reopen for (a) heading and (b) two-item list.
      for (const tc of [
        { name: "heading", replacement: "## Revised harbour heading [note:1]" },
        {
          name: "two-item-list",
          replacement: "- First revised harbour item [note:1]\n- Second revised harbour item",
        },
      ]) {
        const { mindId, client } = await importWordBytes(
          core,
          sources,
          buildRichWordDocx({ withAnchors: true }),
          { name: `Undo-${tc.name}.docx`, origin: "own", addOriginal: false },
        );
        await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
        let editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        const beforeJson = JSON.stringify(editor.getJSON());
        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        const targetPara = String(read.structuredContent?.markdown ?? "").match(
          /^(¶\d+)[^\n]*harbour berth/m,
        )?.[1];
        const beforeSteps = steps.length;
        const prop = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: String(read.structuredContent?.version ?? ""),
            changes: [{ paragraph: targetPara, text: tc.replacement }],
          },
        })) as ToolAnswer;
        expect(prop.isError ?? false).toBe(false);
        expect(prop.structuredContent?.status).toBe("applied");
        await client.settled();

        const stepId = steps.length > beforeSteps ? steps.at(-1) : undefined;
        expect(stepId).toBeTruthy();
        if (!stepId) throw new Error("Missing Undo step id");

        const afterJson = JSON.stringify(editor.getJSON());
        expect(afterJson).not.toBe(beforeJson);

        // 1-step Undo -> exact before state.
        expect(await core.undoAgentChange(stepId)).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

        // 1-step Redo -> exact after state -> close & reopen -> persists with valid export.
        expect(await core.redoAgentChange(stepId)).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(afterJson);

        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mindId);
        const reopened = await connectToMind(core, mindId);
        editor = boundEditor(reopened, [ProposalReview]);
        await reopened.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(afterJson);

        const reopenedRes = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          `${tc.name}/reopened`,
        );
        assertRichExport(reopenedRes, `${tc.name}/reopened`, true);

        editor.destroy();
        reopened.doc.destroy();
        await core.closeMind(mindId);
      }
      // Hand-made quotation preserves every Word piece and cross-paragraph bookmark too.
      {
        const { mindId, client } = await importWordBytes(core, sources, buildRichWordDocx(), {
          name: "HandQuote.docx",
          origin: "own",
          addOriginal: false,
        });
        const editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        let targetPos = -1;
        editor.state.doc.descendants((node, pos) => {
          if (
            targetPos < 0 &&
            node.type.name === "paragraph" &&
            node.textContent.includes("harbour berth")
          ) {
            targetPos = pos + 1;
          }
        });
        expect(targetPos).toBeGreaterThan(0);
        editor.chain().setTextSelection(targetPos).toggleBlockquote().run();
        await client.settled();

        const res = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          "hand-quotation",
        );
        assertRichExport(res, "hand-quotation", true);

        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mindId);
      }
    });
  }, 60_000);

  it("reports omitted kept pieces once in propose_changes (EN and ZH), and aligns echoed table fields without duplication", async () => {
    await withWordAgent(async ({ core, sources, coastId, agent }) => {
      const simpleDocx = wordFile({
        body: [
          paragraph(
            `<w:bookmarkStart w:id="5" w:name="bm_silent"/>` +
              `${run("Before ")}${picture("rIdImg1", "Harbour map")}${run(" and ")}${ATOM_EQUATION}${run(" end")}${noteMark("footnote", 1)}` +
              `<w:bookmarkEnd w:id="5"/>`,
          ),
        ].join(""),
        footnotes: note("footnote", 1, ["Drop me."]),
        media: { rIdImg1: { name: "media/image1.png", data: PNG } },
      });
      const { mindId, client } = await importWordBytes(core, sources, simpleDocx, {
        name: "StayedNotice.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coastId });
      // Also insert an inline pageBreak into ¶1 so we verify pageBreak reporting too.
      client.doc.transact(() => {
        const p = client.blocks.get(0) as Y.XmlElement;
        p.insert(p.length, [createElement({ type: PAGE_BREAK_NODE })]);
      });
      await client.settled();

      const read1 = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const v1 = String(read1.structuredContent?.version ?? "");

      // 1. Omitting the inline picture, equation, and page break (plus footnote): stayed names
      //    only the picture, equation, and page break (never the footnote or invisible bookmark).
      const omit = (await agent.callTool({
        name: "propose_changes",
        arguments: { mindId, version: v1, changes: [{ paragraph: "¶1", text: "Before and end" }] },
      })) as ToolAnswer;
      expect(omit.isError ?? false).toBe(false);
      const stayedEn = String(omit.structuredContent?.stayed ?? "");
      expect(stayedEn).toContain("Harbour map");
      expect(stayedEn).toContain("E=mc2");
      expect(stayedEn).toContain("Page break");
      expect(stayedEn).toContain("only the User can delete");
      expect(stayedEn).not.toContain("bm_silent");
      expect(stayedEn).not.toContain("Drop me");

      // 2. Reject and retry in zh-CN omitting only the picture (no-op waiting=0 check too):
      //    stayed is localized in Simplified Chinese.
      client.doc.transact(() => resolveProposals(client.blocks, () => true, "reject"));
      await client.settled();
      await core.updateSettings({ user: { language: "zh-CN" } });
      try {
        const readZh = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        const omitZh = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: String(readZh.structuredContent?.version ?? ""),
            changes: [{ paragraph: "¶1", text: "Before and E=mc2 end" }],
          },
        })) as ToolAnswer;
        const stayedZh = String(omitZh.structuredContent?.stayed ?? "");
        expect(stayedZh).toContain("Harbour map");
        expect(stayedZh).toContain("分页符");
        expect(stayedZh).toContain("只有用户才能删除");
        expect(stayedZh).not.toContain("E=mc2");
      } finally {
        await core.updateSettings({ user: { language: "en" } });
      }

      // 3. Reject, then echo picture & equation on a paragraph with NO page break (remove pageBreak
      //    first) while omitting [note:1]: stayed is undefined (footnote omission is silent).
      client.doc.transact(() => {
        resolveProposals(client.blocks, () => true, "reject");
        const p = client.blocks.get(0) as Y.XmlElement;
        const children = p.toArray();
        for (let i = children.length - 1; i >= 0; i--) {
          const c = children[i];
          if (c instanceof Y.XmlElement && c.nodeName === PAGE_BREAK_NODE) p.delete(i, 1);
        }
      });
      await client.settled();
      const readEcho = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const echoed = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(readEcho.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", text: "Updated ![Harbour map](in-note) and E=mc2 end" }],
        },
      })) as ToolAnswer;
      expect(echoed.structuredContent?.stayed).toBeUndefined();

      // 4. Reject, then omit ONLY the picture (zero text hunks -> waiting=0): stayed still fires.
      client.doc.transact(() => resolveProposals(client.blocks, () => true, "reject"));
      await client.settled();
      const readNoOp = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const onlyOmitPic = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(readNoOp.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", text: "Before  and E=mc2 end [note:1]" }],
        },
      })) as ToolAnswer;
      expect(onlyOmitPic.structuredContent?.waiting).toBe(0);
      expect(String(onlyOmitPic.structuredContent?.stayed ?? "")).toContain("Harbour map");

      // 5. Whole-paragraph removal: stayed is undefined.
      const readDel = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const removed = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version: String(readDel.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", remove: true }],
        },
      })) as ToolAnswer;
      expect(removed.structuredContent?.stayed).toBeUndefined();

      client.doc.destroy();
      await core.closeMind(mindId);

      // 5. Paragraph holding a Word field turned into a table echoing the field places the field
      //    inside the table cell with no duplicate trailing paragraph and no `stayed` field.
      const { mindId: tblMindId, client: tblClient } = await importWordBytes(
        core,
        sources,
        wordFile({
          body: paragraph(
            `${run("Under ")}${field("REF clause42", "Clause 4.2")}${run(" applies.")}`,
          ),
        }),
        { name: "FieldToTable.docx", origin: "own", addOriginal: false },
      );
      await core.moveToFolder({ mindIds: [tblMindId], folderId: coastId });
      const editor = boundEditor(tblClient, [ProposalReview]);
      await tblClient.settled();

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId: tblMindId, named: true },
      })) as ToolAnswer;
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: tblMindId,
          version: String(read.structuredContent?.version ?? ""),
          changes: [{ paragraph: "¶1", text: "| Text |\n| --- |\n| Under Clause 4.2 applies. |" }],
        },
      })) as ToolAnswer;
      await tblClient.settled();
      expect(prop.isError ?? false).toBe(false);
      expect(prop.structuredContent?.stayed).toBeUndefined();

      resolveInEditor(editor, "all", "accept");
      await tblClient.settled();
      const topNodes = editor.getJSON().content ?? [];
      expect(topNodes).toHaveLength(1);
      expect(topNodes[0]?.type).toBe("table");
      expect(JSON.stringify(topNodes[0])).toContain(WORD_ATOM_NODE);
      expect(JSON.stringify(topNodes[0])).toContain("Clause 4.2");

      // 6. Rewrite puts a table first and repeats the field in the paragraph after it:
      //    exactly one field after Accept, no `stayed`, and Reject gives the first text back.
      editor.commands.undo();
      await tblClient.settled();
      resolveInEditor(editor, "all", "reject");
      await tblClient.settled();
      const origJson = JSON.stringify(editor.getJSON());
      const readAfterReject = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId: tblMindId, named: true },
      })) as ToolAnswer;
      const propTableThenPara = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: tblMindId,
          version: String(readAfterReject.structuredContent?.version ?? ""),
          changes: [
            {
              paragraph: "¶1",
              text: "| Col |\n| --- |\n| Summary |\n\nSee Clause 4.2 for full details below.",
            },
          ],
        },
      })) as ToolAnswer;
      await tblClient.settled();
      expect(propTableThenPara.isError ?? false).toBe(false);
      expect(propTableThenPara.structuredContent?.stayed).toBeUndefined();

      resolveInEditor(editor, "all", "reject");
      await tblClient.settled();
      expect(JSON.stringify(editor.getJSON())).toBe(origJson);

      editor.commands.undo();
      await tblClient.settled();
      resolveInEditor(editor, "all", "accept");
      await tblClient.settled();
      const afterNodes = editor.getJSON().content ?? [];
      expect(afterNodes.map((n) => n.type)).toEqual(["table", "paragraph"]);
      const atomMatches = JSON.stringify(afterNodes).match(new RegExp(WORD_ATOM_NODE, "g")) ?? [];
      expect(atomMatches).toHaveLength(1);
      expect(JSON.stringify(afterNodes[1])).toContain("Clause 4.2");

      editor.destroy();
      tblClient.doc.destroy();
      await core.closeMind(tblMindId);
    });
  }, 45_000);

  it("handles multiline text boxes, cross-formatting field echoes, enclosing bookmarks, and User footnotes on Reject", () => {
    // 1. Multiline Word atom ("Box one\nBox two") echoed across a hardBreak aligns as one node.
    const boxNode = {
      name: WORD_ATOM_NODE,
      attributes: { kind: "textBox", label: "Text box", text: "Box one\nBox two" },
    };
    const aligned = alignInlineNodes(
      [
        { key: "Monday" },
        { key: " " },
        { key: "\u0000n:wordAtom:1", inlineShown: "Box one\nBox two", keep: true, node: boxNode },
      ],
      [
        { key: "Tuesday", text: "Tuesday" },
        { key: " ", text: " " },
        { key: "Box", text: "Box" },
        { key: " ", text: " " },
        { key: "one", text: "one" },
        { key: "\u0000b", node: { name: "hardBreak", attributes: {} } },
        { key: "Box", text: "Box" },
        { key: " ", text: " " },
        { key: "two", text: "two" },
      ],
      (s) => s.match(/\S+|\s+/g) ?? [],
    );
    expect(aligned.map((t) => t.node?.name ?? t.text)).toEqual(["Tuesday", " ", WORD_ATOM_NODE]);

    // 2. Field echoed across bold/plain boundary inside a non-prefix bookmark pair stays enclosed.
    const bmStart = { name: WORD_ATOM_NODE, attributes: { kind: "bookmark", label: "bm_s" } };
    const fieldNode = {
      name: WORD_ATOM_NODE,
      attributes: { kind: "field", label: "REF", text: "Clause 4.2" },
    };
    const bmEnd = { name: WORD_ATOM_NODE, attributes: { kind: "bookmark", label: "bm_e" } };
    const restored = restoreReplacedInline(
      [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [
            { type: "text", text: "Under " },
            { type: "text", text: "Clause", marks: [{ type: "bold" }] },
            { type: "text", text: " 4.2" },
          ],
        },
      ],
      [
        {
          tokens: [
            { key: "Under", text: "Under" },
            { key: " ", text: " " },
            { key: "bm_s", keep: true, node: bmStart },
            { key: "fld", keep: true, inlineShown: "Clause 4.2", node: fieldNode },
            { key: "bm_e", keep: true, node: bmEnd },
          ],
        },
      ],
      new Set(),
    );
    expect(
      (restored.nodes[0]?.content ?? []).map((n) => (n.type === "text" ? n.text : n.attrs?.label)),
    ).toEqual(["Under ", "bm_s", "REF", "bm_e"]);
    expect(restored.stayed).toEqual([]);

    // 2b. Heading + table replacement restores echoed field inside the table cell without stayed.
    const headingAndTable = restoreReplacedInline(
      [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Under Clause 4.2." }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
      [
        {
          tokens: [
            { key: "Under", text: "Under" },
            { key: " ", text: " " },
            { key: "fld", keep: true, inlineShown: "Clause 4.2", node: fieldNode },
          ],
        },
      ],
      new Set(),
    );
    expect(headingAndTable.stayed).toEqual([]);
    expect(JSON.stringify(headingAndTable.nodes[0])).not.toContain("REF");
    expect(JSON.stringify(headingAndTable.nodes[1])).toContain("REF");

    // 3. User-authored footnote inside an AI-inserted paragraph survives Reject.
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("blocks");
    blocks.insert(0, [
      createElement({
        type: "paragraph",
        attrs: {
          [PROPOSAL_ATTRIBUTE]: {
            id: "p-1",
            request: "req-1",
            kind: "insert",
            target: recordedTarget(""),
          },
        },
        content: [
          { type: "text", text: "AI draft ", marks: [{ type: GENERATED_MARK }] },
          {
            type: FOOTNOTE_NODE,
            attrs: { id: "user-fn-1" },
            content: [{ type: "text", text: "User own note" }],
          },
        ],
      }),
    ]);
    resolveProposals(blocks, (ref) => ref.id === "p-1", "reject");
    const keptXml = blocks.get(0)?.toString() ?? "";
    expect(keptXml).toContain("user-fn-1");
    expect(keptXml).not.toContain("AI draft");
  });
});
