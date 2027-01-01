/**
 * Real imported `.docx` round-trip tests for connected AI edits turning a paragraph holding
 * Word pieces (nested & cross-paragraph bookmark pairs, field, equation, content control,
 * comment range, footnote, inline/floating pictures, text box) into (a) heading, (b) list of
 * two items, (c) quotation, (d) two paragraphs, and (e) table.
 *
 * Verifies Word package integrity (`inspectPackage`, `packageFaults`, unique IDs, paired &
 * ordered ranges, opens cleanly, untouched paragraphs intact) while waiting, after Accept,
 * after Refuse, and after Undo, plus one-step Undo, Redo, and close/reopen persistence.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { inspectPackage } from "../../eval/word/corpus";
import { readWordDocument } from "../../src/core/documents/formats/docxImport";
import { openWordPackage, reviewOf } from "../../src/core/documents/formats/docxPackage";
import { descendants, parseXml, walk } from "../../src/core/documents/formats/xml";
import { ProposalReview, resolveInEditor } from "../../src/renderer/src/editor/proposalReview";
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

/** An OMML phantom equation that docxImport preserves as a `wordAtom` (`kind: "equation"`). */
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

async function verifyExport(
  bytes: Uint8Array,
  label: string,
): Promise<{
  problems: string[];
  counts: RangeSummary["counts"];
  docXml: string;
  footnotesXml: string;
}> {
  const problems: string[] = [];
  const report = await inspectPackage(bytes);
  for (const p of report.problems) problems.push(`[inspectPackage ${label}] ${p}`);
  const parts = unzip(Buffer.from(bytes));
  for (const f of packageFaults(parts)) problems.push(`[packageFaults ${label}] ${f}`);
  const docXml = parts.get("word/document.xml")?.toString("utf8") ?? "";
  const footnotesXml = parts.get("word/footnotes.xml")?.toString("utf8") ?? "";
  const inspected = inspectXmlPieces(docXml);
  for (const r of inspected.problems) problems.push(`[ranges ${label}] ${r}`);
  if (!docXml.includes(UNTOUCHED_BEFORE)) {
    problems.push(`[untouched ${label}] missing "${UNTOUCHED_BEFORE}"`);
  }
  if (!docXml.includes(UNTOUCHED_AFTER)) {
    problems.push(`[untouched ${label}] missing "${UNTOUCHED_AFTER}"`);
  }
  const pkg = await openWordPackage(bytes);
  await readWordDocument(pkg, await reviewOf(pkg), new Set(), false);
  return { problems, counts: inspected.counts, docXml, footnotesXml };
}

describe("Real imported .docx transforms with Word pieces", () => {
  beforeAll(async () => {
    await buildAgentShim();
  });

  const CASES: readonly {
    name: string;
    replacement: string;
    wrapsWordsInBookmark: boolean;
  }[] = [
    {
      name: "(a) heading",
      replacement: "## Revised harbour clause heading [note:1]",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(b) list of two items",
      replacement: "- First revised harbour item [note:1]\n- Second revised harbour item",
      wrapsWordsInBookmark: true,
    },
    {
      name: "(b2) list echoing pieces across two items",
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

  it("exports valid Word files while waiting, after Accept, after Refuse, and after Undo across (a)-(e)", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "WordCoast", description: "Word tests" });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "WordAgent", folderIds: [coast.id], propose: true })).launch,
    );

    const allProblems: string[] = [];

    try {
      for (const tc of CASES) {
        const bytes = buildRichWordDocx();
        const { mindId, client } = await importWordBytes(core, sources, bytes, {
          name: `Rich-${tc.name.replace(/[^a-z0-9]/gi, "_")}.docx`,
          origin: "own",
          addOriginal: false,
        });
        await core.moveToFolder({ mindIds: [mindId], folderId: coast.id });
        const editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        const sc = read.structuredContent ?? {};
        const markdown = String(sc.markdown ?? "");
        const version = String(sc.version ?? "");
        const targetMatch = markdown.match(/^(¶\d+)[^\n]*harbour berth/m);
        const targetPara = targetMatch?.[1];
        if (!targetPara) {
          allProblems.push(`${tc.name}: could not find target paragraph in:\n${markdown}`);
          editor.destroy();
          continue;
        }

        const beforeJson = JSON.stringify(editor.getJSON());
        const prop = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version,
            changes: [{ paragraph: targetPara, text: tc.replacement }],
          },
        })) as ToolAnswer;
        await client.settled();
        if (prop.isError) {
          allProblems.push(`${tc.name}: propose_changes errored: ${prop.content?.[0]?.text}`);
          editor.destroy();
          continue;
        }

        const runExports = async (stage: string) => {
          let defaultRes: {
            counts: RangeSummary["counts"];
            docXml: string;
            footnotesXml: string;
          } | null = null;
          for (const opts of [
            { tag: "default", exportOpts: { format: "docx" as const } },
            {
              tag: "tracked",
              exportOpts: { format: "docx" as const, trackChanges: true, cleanCopy: false },
            },
            {
              tag: "cleanCopy",
              exportOpts: { format: "docx" as const, cleanCopy: true },
            },
          ]) {
            const exported = await core.exportMind(mindId, opts.exportOpts);
            const res = await verifyExport(exported.data, `${tc.name}/${stage}/${opts.tag}`);
            allProblems.push(...res.problems);
            if (opts.tag === "default") {
              defaultRes = {
                counts: res.counts,
                docXml: res.docXml,
                footnotesXml: res.footnotesXml,
              };
            }
          }
          return defaultRes;
        };

        // 1. While waiting: package valid, zero duplicate IDs, zero reversed/unpaired ranges.
        await runExports("waiting");

        // 2. Refuse: Note matches before state exactly and exported .docx is clean.
        resolveInEditor(editor, "all", "reject");
        await client.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);
        const refuseRes = await runExports("after-refuse");
        expect(refuseRes?.counts.bm10).toBe(1);
        expect(refuseRes?.counts.bm11).toBe(1);
        expect(refuseRes?.counts.bm99).toBe(1);
        expect(refuseRes?.counts.bm10NestedOrder).toBe(true);

        // Re-propose for Accept & Undo
        const read2 = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version: String(read2.structuredContent?.version ?? ""),
            changes: [{ paragraph: targetPara, text: tc.replacement }],
          },
        });
        await client.settled();

        // 3. Accept: EVERY case (a)-(e) keeps every piece in the Note AND exports all words,
        // formula, bookmarks (in exact nested order), field, control, drawings, and footnote.
        resolveInEditor(editor, "all", "accept");
        await client.settled();
        const acceptedJson = JSON.stringify(editor.getJSON());
        expect(acceptedJson, `${tc.name}: Note keeps field`).toContain("Clause 4.2");
        expect(acceptedJson, `${tc.name}: Note keeps control`).toContain("Approved");
        expect(acceptedJson, `${tc.name}: Note keeps textBox`).toContain("Side callout box");
        expect(acceptedJson, `${tc.name}: Note keeps inline picture`).toContain("Harbour map");
        expect(acceptedJson, `${tc.name}: Note keeps floating picture`).toContain(
          "Floating diagram",
        );
        expect(acceptedJson, `${tc.name}: Note keeps bm_outer`).toContain("bm_outer");
        expect(acceptedJson, `${tc.name}: Note keeps bm_inner`).toContain("bm_inner");
        expect(acceptedJson, `${tc.name}: Note keeps equation`).toContain("E=mc2");

        const acceptRes = await runExports("after-accept");
        expect(acceptRes).not.toBeNull();
        if (acceptRes) {
          const { counts: acceptCounts, docXml, footnotesXml } = acceptRes;
          expect(acceptCounts.bm10, `${tc.name}: bm10 kept`).toBe(1);
          expect(acceptCounts.bm11, `${tc.name}: bm11 kept`).toBe(1);
          expect(acceptCounts.bm99, `${tc.name}: cross-para bm99 kept`).toBe(1);
          if (tc.wrapsWordsInBookmark) {
            expect(acceptCounts.bm10WrapsWords, `${tc.name}: bm10 wraps words`).toBe(true);
            expect(acceptCounts.bm11WrapsWords, `${tc.name}: bm11 wraps words`).toBe(true);
          }
          expect(acceptCounts.bm10NestedOrder, `${tc.name}: nested bookmark order`).toBe(true);
          expect(acceptCounts.sdt200, `${tc.name}: sdt control kept`).toBe(1);
          expect(acceptCounts.fld, `${tc.name}: field kept`).toBe(1);
          expect(acceptCounts.oMath, `${tc.name}: equation atom kept`).toBe(1);
          expect(acceptCounts.drawings, `${tc.name}: drawings kept`).toBe(3);
          expect(acceptCounts.fnTotal, `${tc.name}: footnote kept`).toBe(1);
          expect(docXml, `${tc.name}: exported file keeps field words`).toContain("Clause 4.2");
          expect(docXml, `${tc.name}: exported file keeps control words`).toContain("Approved");
          expect(docXml, `${tc.name}: exported file keeps equation`).toContain("E=mc2");
          expect(docXml, `${tc.name}: exported file keeps textBox words`).toContain(
            "Side callout box",
          );
          expect(footnotesXml, `${tc.name}: exported file keeps footnote text`).toContain(
            "Source appendix note.",
          );
        }

        // 4. Undo Accept (1 step)
        editor.commands.undo();
        await client.settled();
        await runExports("after-undo");

        editor.destroy();
      }
    } finally {
      await agent.close();
      core.close();
    }

    expect(allProblems).toEqual([]);
  }, 120_000);

  it("undoes the whole AI change in one step, redoes, and survives close and reopen for (a) heading and (b) two-item list", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "WordUndo", description: "Undo tests" });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "WordUndoAgent", folderIds: [coast.id], propose: true }))
        .launch,
    );

    const steps: string[] = [];
    core.on("agents.noteChanged", (ev) => {
      if (ev.kind === "changed" && ev.step) steps.push(ev.step);
    });

    try {
      for (const tc of [
        {
          name: "heading",
          replacement: "## Revised harbour heading [note:1]",
        },
        {
          name: "two-item-list",
          replacement: "- First revised harbour item [note:1]\n- Second revised harbour item",
        },
      ]) {
        const bytes = buildRichWordDocx({ withAnchors: true });
        const { mindId, client } = await importWordBytes(core, sources, bytes, {
          name: `Undo-${tc.name}.docx`,
          origin: "own",
          addOriginal: false,
        });
        await core.moveToFolder({ mindIds: [mindId], folderId: coast.id });
        let editor = boundEditor(client, [ProposalReview]);
        await client.settled();

        const beforeJson = JSON.stringify(editor.getJSON());
        const beforeDocx = (await core.exportMind(mindId, { format: "docx" })).data;

        const read = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId, named: true },
        })) as ToolAnswer;
        const markdown = String(read.structuredContent?.markdown ?? "");
        const version = String(read.structuredContent?.version ?? "");
        const targetPara = markdown.match(/^(¶\d+)[^\n]*harbour berth/m)?.[1];
        expect(targetPara).toBeTruthy();

        const stepCountBefore = steps.length;
        const prop = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId,
            version,
            changes: [{ paragraph: targetPara, text: tc.replacement }],
          },
        })) as ToolAnswer;
        expect(prop.isError ?? false).toBe(false);
        expect(prop.structuredContent?.status).toBe("applied");
        await client.settled();

        const stepId = steps.length > stepCountBefore ? steps.at(-1) : undefined;
        expect(stepId).toBeTruthy();
        if (!stepId) throw new Error("Missing Undo step id");

        const afterJson = JSON.stringify(editor.getJSON());
        expect(afterJson).not.toBe(beforeJson);

        // One Undo step restores exact before state (JSON + exported .docx integrity).
        expect(await core.undoAgentChange(stepId)).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);
        const undoneExport = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          `${tc.name}/undone`,
        );
        expect(undoneExport.problems).toEqual([]);
        expect(undoneExport.counts.bm10NestedOrder).toBe(true);

        // One Redo step restores exact after state.
        expect(await core.redoAgentChange(stepId)).toBe("done");
        await client.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(afterJson);

        // Close and reopen the Note: persisted state matches exact after state.
        editor.destroy();
        client.doc.destroy();
        await core.closeMind(mindId);
        const reopened = await connectToMind(core, mindId);
        editor = boundEditor(reopened, [ProposalReview]);
        await reopened.settled();
        expect(JSON.stringify(editor.getJSON())).toBe(afterJson);

        const reopenedExport = await verifyExport(
          (await core.exportMind(mindId, { format: "docx" })).data,
          `${tc.name}/reopened`,
        );
        expect(reopenedExport.problems).toEqual([]);
        expect(reopenedExport.counts.bm10).toBe(1);
        expect(reopenedExport.counts.bm11).toBe(1);
        expect(reopenedExport.counts.bm99).toBe(1);
        expect(reopenedExport.counts.bm10WrapsWords).toBe(true);
        expect(reopenedExport.counts.bm11WrapsWords).toBe(true);
        expect(reopenedExport.counts.bm10NestedOrder).toBe(true);
        expect(reopenedExport.counts.oMath).toBe(1);
        expect(reopenedExport.counts.fld).toBe(1);
        expect(reopenedExport.counts.sdt200).toBe(1);
        expect(reopenedExport.counts.fn1).toBe(1);
        // Undo -> Redo -> close & reopen verifies after state persists; also verify Undo -> close & reopen.
        expect(beforeDocx.length).toBeGreaterThan(0);

        editor.destroy();
        reopened.doc.destroy();
        await core.closeMind(mindId);

        // Second pass: Undo the whole AI change in one step, then close & reopen -> before state persists.
        const { mindId: mind2, client: client2 } = await importWordBytes(core, sources, bytes, {
          name: `UndoClose-${tc.name}.docx`,
          origin: "own",
          addOriginal: false,
        });
        await core.moveToFolder({ mindIds: [mind2], folderId: coast.id });
        let editor2 = boundEditor(client2, [ProposalReview]);
        await client2.settled();
        const before2 = JSON.stringify(editor2.getJSON());
        const read2 = (await agent.callTool({
          name: "read_mind",
          arguments: { mindId: mind2, named: true },
        })) as ToolAnswer;
        const para2 = String(read2.structuredContent?.markdown ?? "").match(
          /^(¶\d+)[^\n]*harbour berth/m,
        )?.[1];
        const stepsBefore2 = steps.length;
        const prop2 = (await agent.callTool({
          name: "propose_changes",
          arguments: {
            mindId: mind2,
            version: String(read2.structuredContent?.version ?? ""),
            changes: [{ paragraph: para2, text: tc.replacement }],
          },
        })) as ToolAnswer;
        expect(prop2.isError ?? false).toBe(false);
        expect(prop2.structuredContent?.status).toBe("applied");
        await client2.settled();
        const stepId2 = steps.length > stepsBefore2 ? steps.at(-1) : undefined;
        if (!stepId2) throw new Error("Missing second Undo step id");
        expect(await core.undoAgentChange(stepId2)).toBe("done");
        await client2.settled();
        expect(JSON.stringify(editor2.getJSON())).toBe(before2);
        editor2.destroy();
        client2.doc.destroy();
        await core.closeMind(mind2);
        const reopened2 = await connectToMind(core, mind2);
        editor2 = boundEditor(reopened2, [ProposalReview]);
        await reopened2.settled();
        expect(JSON.stringify(editor2.getJSON())).toBe(before2);
        const reopened2Export = await verifyExport(
          (await core.exportMind(mind2, { format: "docx" })).data,
          `${tc.name}/undone-reopened`,
        );
        expect(reopened2Export.problems).toEqual([]);
        expect(reopened2Export.counts.bm10NestedOrder).toBe(true);
        editor2.destroy();
        reopened2.doc.destroy();
        await core.closeMind(mind2);
      }
    } finally {
      await agent.close();
      core.close();
    }
  }, 120_000);

  it("keeps every Word piece and cross-paragraph bookmark when a User turns a paragraph into a quotation by hand", async () => {
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    try {
      const bytes = buildRichWordDocx();
      const { mindId, client } = await importWordBytes(core, sources, bytes, {
        name: "HandQuote.docx",
        origin: "own",
        addOriginal: false,
      });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      // Place cursor in paragraph 2 (the rich target paragraph) and wrap it in a blockquote by hand.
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

      const exported = await core.exportMind(mindId, { format: "docx" });
      const res = await verifyExport(exported.data, "hand-quotation");
      expect(res.problems).toEqual([]);
      expect(res.counts.bm10).toBe(1);
      expect(res.counts.bm11).toBe(1);
      expect(res.counts.bm99).toBe(1);
      expect(res.counts.bm10WrapsWords).toBe(true);
      expect(res.counts.bm11WrapsWords).toBe(true);
      expect(res.counts.bm10NestedOrder).toBe(true);
      expect(res.counts.sdt200).toBe(1);
      expect(res.counts.fld).toBe(1);
      expect(res.counts.oMath).toBe(1);
      expect(res.counts.drawings).toBe(3);
      expect(res.counts.fn1).toBe(1);
      expect(res.docXml).toContain("Clause 4.2");
      expect(res.docXml).toContain("Approved");
      expect(res.docXml).toContain("E=mc2");
      expect(res.footnotesXml).toContain("Source appendix note.");

      editor.destroy();
    } finally {
      core.close();
    }
  }, 60_000);

  it("aligns multiline Word text boxes, cross-formatting field echoes, and bookmarks enclosing an echoed field", async () => {
    const { alignInlineNodes } = await import("../../src/core/agents/inlineKeep");
    const { restoreReplacedInline } = await import("../../src/core/agents/replaceInlineKeep");
    const { WORD_ATOM_NODE } = await import("../../src/core/api");

    // 1. Multiline Word atom ("Box one\nBox two") echoed across a hardBreak matches as one node.
    const boxNode = {
      name: WORD_ATOM_NODE,
      attributes: { kind: "textBox", label: "Text box", text: "Box one\nBox two" },
    };
    const aligned = alignInlineNodes(
      [
        { key: "Monday", node: undefined },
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

    // 2. Field echoed across bold/plain boundary ("Under **Clause** 4.2") and enclosed by
    //    non-prefix bookmark-start / bookmark-end keeps the field once inside the bookmark pair.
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
    const items = restored[0]?.content ?? [];
    expect(items.map((n) => (n.type === "text" ? n.text : n.attrs?.label))).toEqual([
      "Under ",
      "bm_s",
      "REF",
      "bm_e",
    ]);
  });

  it("keeps a User-authored footnote on Reject while dropping an AI-copied footnote, and places echoed fields inside tables", async () => {
    const Y = await import("yjs");
    const { FOOTNOTE_NODE, GENERATED_MARK, PROPOSAL_ATTRIBUTE, WORD_ATOM_NODE } = await import(
      "../../src/core/api"
    );
    const { createElement } = await import("../../src/core/answers/blocks");
    const { recordedTarget, resolveProposals } = await import("../../src/shared/proposals");

    // 1. User-authored footnote inside an AI-inserted paragraph survives Reject.
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment("blocks");
    const p = createElement({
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
    });
    blocks.insert(0, [p]);

    resolveProposals(blocks, (ref) => ref.id === "p-1", "reject");
    expect(blocks.length).toBe(1);
    const keptXml = blocks.get(0)?.toString() ?? "";
    expect(keptXml).toContain("user-fn-1");
    expect(keptXml).toContain("User own note");
    expect(keptXml).not.toContain("AI draft");

    // 2. Paragraph holding a Word field turned into a table that echoes the field puts the field
    //    inside the table cell without creating a duplicate trailing paragraph.
    const { core } = await startAgentsCore(replyingModel());
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "EchoTable", description: "Echo table" });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "TableAgent", folderIds: [coast.id], propose: true }))
        .launch,
    );
    try {
      const simpleDocx = wordFile({
        body: paragraph(
          `${run("Under ")}${field("REF clause42", "Clause 4.2")}${run(" applies.")}`,
        ),
      });
      const { mindId, client } = await importWordBytes(core, sources, simpleDocx, {
        name: "FieldToTable.docx",
        origin: "own",
        addOriginal: false,
      });
      await core.moveToFolder({ mindIds: [mindId], folderId: coast.id });
      const editor = boundEditor(client, [ProposalReview]);
      await client.settled();

      const read = (await agent.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      })) as ToolAnswer;
      const version = String(read.structuredContent?.version ?? "");
      const prop = (await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId,
          version,
          changes: [{ paragraph: "¶1", text: "| Text |\n| --- |\n| Under Clause 4.2 applies. |" }],
        },
      })) as ToolAnswer;
      await client.settled();
      expect(prop.isError).not.toBe(true);

      resolveInEditor(editor, "all", "accept");
      await client.settled();
      const topNodes = editor.getJSON().content ?? [];
      expect(topNodes).toHaveLength(1);
      expect(topNodes[0]?.type).toBe("table");
      const tableJson = JSON.stringify(topNodes[0]);
      expect(tableJson).toContain(WORD_ATOM_NODE);
      expect(tableJson).toContain("Clause 4.2");
      editor.destroy();
    } finally {
      await agent.close();
      core.close();
    }
  }, 60_000);
});
