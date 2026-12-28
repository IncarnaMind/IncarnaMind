/**
 * Context frames delivered to outside checks:
 * - M-G: sentence directly before the first item of a list/draw (clipped to 200 chars, crosses page breaks, never headings/tables, respects left-out & walls)
 * - M-D: opening paragraph of a long section when a section continues across draws (deduplicated once per list)
 * - M-B: inline footnotes (separate verdicts preserved, #4978) and same-section/page asterisk/dagger notes
 * - W-A: deck slides once per slide per list with chart axis titles and speaker notes, zero cross-slide bleed, left-out & walled blocks stripped
 * - M-A: note-marked lines directly under a table (clipped to 300 chars, deduplicated on table frame)
 * - Stored results from earlier versions do not turn stale on any of these files or Notes
 * - Whole-file Check, one-sentence file check, and one-sentence Note check all share these frames
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  DOCUMENT_CHIP_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_SETTINGS_FIELD,
} from "../../src/core";
import type { AgentCheckFrame, AgentCheckSentence } from "../../src/core/agents/access/checkTypes";
import { markedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { chartLines } from "../../src/core/documents/formats/officeChartText";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { mindScopeOf } from "../../src/shared/mindScope";
import { verificationOf, writeVerification } from "../../src/shared/verification";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { called, citeOf, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../helpers/pptx";
import { escapeXml, paragraph, run, table, wordFile } from "../helpers/word";

interface CapturedDraw {
  sentences: AgentCheckSentence[];
  frames: AgentCheckFrame[];
  slides?: Record<string, string>;
  how: string;
}

const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const PPTX_NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const wordFootnoted = (before: string, id: number, after: string) =>
  `<w:p>${run(before)}<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>${after ? run(after) : ""}</w:p>`;

const wordFootnoteDef = (id: number, text: string) =>
  `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>${run(` ${text}`)}</w:p></w:footnote>`;

const wordPageBreak = () => `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;

function barChartXml(
  title: string,
  axisTitle: string,
  cats: readonly string[],
  vals: readonly string[],
  series: string,
): string {
  const pts = (arr: readonly string[]) =>
    `<c:ptCount val="${arr.length}"/>${arr.map((v, i) => `<c:pt idx="${i}"><c:v>${escapeXml(v)}</c:v></c:pt>`).join("")}`;
  return (
    `${XML_HEAD}<c:chartSpace xmlns:c="${CHART_NS}" ${PPTX_NS}><c:chart>` +
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
    `<c:plotArea><c:barChart><c:ser><c:idx val="0"/><c:order val="0"/>` +
    `<c:tx><c:strRef><c:f>Data!$B$1</c:f><c:strCache>${pts([series])}</c:strCache></c:strRef></c:tx>` +
    `<c:cat><c:strRef><c:f>Data!$A$2:$A$${cats.length + 1}</c:f><c:strCache>${pts(cats)}</c:strCache></c:strRef></c:cat>` +
    `<c:val><c:numRef><c:f>Data!$B$2:$B$${vals.length + 1}</c:f><c:numCache><c:formatCode>0.0</c:formatCode>${pts(vals)}</c:numCache></c:numRef></c:val>` +
    `</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>` +
    `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>` +
    `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/>` +
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(axisTitle)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
    `<c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`
  );
}

function deckWithSlidesAndChart(): Buffer {
  const slide1Shapes =
    sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 300000, 8000000, 700000),
      body: txBody(para("Q4 EMEA Revenue (USD millions)")),
    }) +
    sp({
      id: 3,
      name: "Body",
      ph: '<p:ph type="body" idx="1"/>',
      spPr: xfrm(457200, 1100000, 8000000, 2200000),
      body: txBody(
        para("Enterprise bookings reached 24.0.") +
          para("Confidential partner rebate stood at 3.5.") +
          para("Secret internal forecast stood at 99.0."),
      ),
    });
  // Slide 2: untitled slide — must NOT inherit Slide 1's title!
  const slide2Shapes = sp({
    id: 2,
    name: "Body",
    ph: '<p:ph type="body" idx="1"/>',
    spPr: xfrm(457200, 600000, 8000000, 3200000),
    body: txBody(para("Engineering headcount stood at 48.")),
  });
  const chartFrame =
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="457200" y="1200000"/><a:ext cx="4800000" cy="3000000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="${CHART_NS}"><c:chart xmlns:c="${CHART_NS}" r:id="rChart"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const slide3Shapes =
    sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 300000, 8000000, 700000),
      body: txBody(para("Fab 18 Output")),
    }) +
    chartFrame +
    sp({
      id: 5,
      name: "Callout",
      txBox: true,
      spPr: xfrm(5500000, 1500000, 3200000, 1800000),
      body: txBody(para("Pre-burn-in estimates only.")),
    });
  const notes1 =
    `${XML_HEAD}<p:notes ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
    sp({
      id: 2,
      name: "Notes",
      ph: '<p:ph type="body" idx="1"/>',
      body: txBody(para("Excludes renewals signed before October.")),
    }) +
    `</p:spTree></p:cSld></p:notes>`;
  return pptxOf({
    slides: [
      {
        shapes: slide1Shapes,
        rels: rel("rNotes", "notesSlide", "../notesSlides/notesSlide1.xml"),
      },
      { shapes: slide2Shapes },
      {
        shapes: slide3Shapes,
        rels: rel("rChart", "chart", "../charts/chart1.xml"),
      },
    ],
    parts: [
      { name: "ppt/notesSlides/notesSlide1.xml", data: notes1 },
      {
        name: "ppt/charts/chart1.xml",
        data: barChartXml(
          "3nm Good Dies",
          "Good dies per wafer (hundreds)",
          ["Q2", "Q3"],
          ["3.9", "4.2"],
          "Yield",
        ),
      },
    ],
  });
}

async function setupHarness(onSupportQuote?: string): Promise<{
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"];
  sources: string;
  folderId: string;
  pairingId: string;
  draws: CapturedDraw[];
  resetDraws: () => void;
  waitEnded: (before: number) => Promise<void>;
  endedCount: () => number;
}> {
  const draws: CapturedDraw[] = [];
  let ended = 0;
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given & {
      frames?: AgentCheckFrame[];
      slides?: Record<string, string>;
      how?: string;
    };
    while (drawn.task && drawn.sentences?.length) {
      draws.push({
        sentences: drawn.sentences as AgentCheckSentence[],
        frames: drawn.frames ?? [],
        ...(drawn.slides && { slides: drawn.slides }),
        how: drawn.how ?? "",
      });
      const passages = new Map(
        ((drawn.passages ?? []) as { ref: string; text: string }[]).map((p) => [p.ref, p.text]),
      );
      const results = drawn.sentences.map((sentence) => {
        if (onSupportQuote) {
          const s = sentence as AgentCheckSentence;
          const cite = (s.passages ?? [])
            .map((ref) => citeOf(passages.get(ref) ?? "", onSupportQuote))
            .find((each): each is string => each !== null);
          if (cite) return { n: s.n, verdict: "supported", cites: [cite] };
        }
        return { n: sentence.n, verdict: "not found" };
      });
      drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results }))
        .given as typeof drawn;
    }
    return { kind: "finished", reply: "" };
  });

  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const sources = await createSourceFolder();
  const refPath = await writeSourceFile(
    sources,
    "Ref.md",
    onSupportQuote
      ? `${onSupportQuote}\n`
      : "Reference facts for checking sentences in this folder.\n",
  );
  const [refDoc] = await addAndProcess(core, [refPath]);
  const folder = await core.createLibraryGroup({ name: "Context", description: "" });
  if (refDoc) await core.assignDocumentGroup(refDoc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  core.on("agents.ownCheck", () => ended++);
  return {
    core,
    sources,
    folderId: folder.id,
    pairingId: pairing.id,
    draws,
    resetDraws: () => {
      draws.length = 0;
    },
    waitEnded: async (before: number) => {
      await expect.poll(() => ended, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 1);
    },
    endedCount: () => ended,
  };
}

const frameFor = (draw: CapturedDraw, sentence: AgentCheckSentence): AgentCheckFrame | undefined =>
  sentence.frame !== undefined ? draw.frames.find((f) => f.id === sentence.frame) : undefined;

describe("outside check context frames (M-G, M-D, M-B, W-A, M-A)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=M-G gives the preceding sentence clipped to 200 chars on only the first sentence of a draw (crossing page breaks, never headings/tables) and M-D gives a long section's opening paragraph once per draw when the section continues; fails_when=anaphora at draw boundaries loses its antecedent, sentences 2+ repeat `before`, or long sections lose their opening scope paragraph
  test("M-G (before) and M-D (sectionOpening) on long sections and across page breaks", async () => {
    const { core, sources, folderId, draws, waitEnded, endedCount } = await setupHarness();
    try {
      const longAntecedent = `${"Background ".repeat(22)}Copper output at Escondida slowed in June.`;
      expect(longAntecedent.length).toBeGreaterThan(200);
      const filler = Array.from({ length: 28 }, (_, i) =>
        paragraph(`Routine log ${i + 1} passed inspection cleanly.`),
      ).join("");
      const docx = wordFile({
        body:
          paragraph("Emergency Department Audit", { style: "Heading1" }) +
          paragraph("All wait times are in minutes excluding walk-out patients.") +
          filler +
          paragraph(longAntecedent) +
          wordPageBreak() +
          paragraph("It stood at 92,000 tonnes in Q3.") +
          paragraph("Gold output reached 41,000 ounces in Q3.") +
          paragraph("Second section", { style: "Heading1" }) +
          paragraph("First sentence under heading two."),
      });
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "LongAudit.docx", docx),
      ]);
      if (!doc) throw new Error("Missing doc");
      await core.assignDocumentGroup(doc.id, folderId);

      const beforeEnded = endedCount();
      await core.checkItem({ item: { kind: "file", documentId: doc.id } });
      await waitEnded(beforeEnded);

      expect(draws.length).toBeGreaterThan(2);
      // Only index 0 of each draw may carry `before`, never sentences[1+].
      for (const draw of draws) {
        for (let i = 1; i < draw.sentences.length; i++) {
          expect(draw.sentences[i]?.before).toBeUndefined();
        }
        const first = draw.sentences[0];
        if (first?.before !== undefined) {
          expect(first.before.length).toBeLessThanOrEqual(200);
        }
      }

      // Draw 0 includes the opening paragraph itself, so it omits sectionOpening.
      const openingDraw = draws.find((d) =>
        d.sentences.some((s) => s.text.includes("excluding walk-out patients")),
      );
      expect(openingDraw).toBeDefined();
      for (const f of openingDraw?.frames ?? []) {
        expect(f.sectionOpening).toBeUndefined();
      }

      // Later draws of the same section carry sectionOpening once on the shared frame.
      const laterDraw = draws.find((d) =>
        d.sentences.some((s) => s.text.includes("It stood at 92,000 tonnes")),
      );
      expect(laterDraw).toBeDefined();
      const target = laterDraw?.sentences.find((s) => s.text.includes("It stood at 92,000 tonnes"));
      expect(target).toBeDefined();
      const targetFrame = laterDraw && target ? frameFor(laterDraw, target) : undefined;
      expect(targetFrame?.sectionOpening).toBe(
        "All wait times are in minutes excluding walk-out patients.",
      );
      // If a draw starts right after a heading, `before` must NOT cross the heading.
      for (const draw of draws) {
        const first = draw.sentences[0];
        if (first?.text === "First sentence under heading two.") {
          expect(first.before).toBeUndefined();
        }
      }

      // One-sentence file check on the sentence right after the page break gets BOTH `before`
      // (clipped to 200 chars, crossing the page break) and `sectionOpening`!
      const fileClient = await connectToFileCheck(core, doc.id);
      let targetBlockId = "";
      for (const node of fileClient.blocks.toArray()) {
        if (
          node instanceof Y.XmlElement &&
          node.toString().includes("It stood at 92,000 tonnes in Q3.")
        ) {
          targetBlockId = String(node.getAttribute("id") ?? "");
          break;
        }
      }
      expect(targetBlockId).not.toBe("");
      draws.length = 0;
      const narrow = await core.checkSentences({
        requestId: randomUUID(),
        mindId: fileClient.targetId,
        from: { blockId: targetBlockId, offset: 0 },
        to: { blockId: targetBlockId, offset: "It stood at 92,000 tonnes in Q3.".length },
        action: "check-against-documents",
      });
      expect(narrow).toMatchObject({ kind: "checked" });
      expect(draws).toHaveLength(1);
      const narrowDraw = draws[0];
      const narrowSent = narrowDraw?.sentences[0];
      expect(narrowSent?.before).toBeDefined();
      expect(narrowSent?.before?.length).toBeLessThanOrEqual(200);
      expect(narrowSent?.before).toContain("Background");
      expect(
        narrowDraw && narrowSent ? frameFor(narrowDraw, narrowSent)?.sectionOpening : undefined,
      ).toBe("All wait times are in minutes excluding walk-out patients.");
    } finally {
      core.close();
    }
  });

  // protects=M-A attaches contiguous note-marked lines directly under a table (<=300 chars) to the table's frame, and M-B attaches inline footnotes (keeping separate footnote verdicts, #4978) and same-section asterisk/dagger notes; fails_when=table notes or footnote/marker notes are dropped, non-note prose attaches as a table note, or footnote verdicts disappear
  test("M-A (tableNote) and M-B (inline footnotes + asterisk/dagger notes) with separate footnote check", async () => {
    const { core, sources, folderId, draws, waitEnded, endedCount } = await setupHarness();
    try {
      const longNote = `Note: Throughput is in millions of TEU, excluding transshipment. ${"Detail ".repeat(50)}`;
      expect(longNote.length).toBeGreaterThan(300);
      const docx = wordFile({
        body:
          paragraph("Ports and Harvest", { style: "Heading1" }) +
          table([
            ["Port", "Throughput"],
            ["Rotterdam", "10.2"],
            ["Hamburg", "6.1"],
          ]) +
          paragraph(longNote) +
          paragraph("Regular prose after the table note should not attach.") +
          paragraph("Soybean yield reached 3.9 tonnes per hectare*.") +
          paragraph("Corn yield reached 9.8 tonnes per hectare†.") +
          wordFootnoted("Escrow holdback equals $15.0 million", 1, ".") +
          paragraph("* Irrigated parcels only.") +
          paragraph("† Organic certified plots only."),
        footnotes: wordFootnoteDef(1, "Terms under Amendment No. 2."),
      });
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(sources, "NotesAndTables.docx", docx),
      ]);
      if (!doc) throw new Error("Missing doc");
      await core.assignDocumentGroup(doc.id, folderId);

      const beforeEnded = endedCount();
      await core.checkItem({ item: { kind: "file", documentId: doc.id } });
      await waitEnded(beforeEnded);

      const allSentences = draws.flatMap((d) =>
        d.sentences.map((s) => ({ draw: d, sentence: s, frame: frameFor(d, s) })),
      );
      const rotterdam = allSentences.find((x) => x.sentence.text.includes("Rotterdam"));
      const hamburg = allSentences.find((x) => x.sentence.text.includes("Hamburg"));
      expect(rotterdam?.frame?.tableNote).toBeDefined();
      expect(rotterdam?.frame?.tableNote?.startsWith("Note: Throughput is in millions")).toBe(true);
      expect(rotterdam?.frame?.tableNote?.length).toBeLessThanOrEqual(300);
      expect(rotterdam?.frame?.tableNote).not.toContain("Regular prose");
      // Both rows share the exact same deduplicated frame id when in the same draw.
      if (rotterdam?.draw === hamburg?.draw) {
        expect(rotterdam?.sentence.frame).toBe(hamburg?.sentence.frame);
      }

      const soy = allSentences.find((x) => x.sentence.text.includes("Soybean yield"));
      expect(soy?.frame?.notes).toBe("* Irrigated parcels only.");

      const corn = allSentences.find((x) => x.sentence.text.includes("Corn yield"));
      expect(corn?.frame?.notes).toBe("† Organic certified plots only.");

      const escrow = allSentences.find((x) => x.sentence.text.includes("Escrow holdback"));
      expect(escrow?.frame?.notes).toBe("Terms under Amendment No. 2.");

      // The footnote's own sentence is still checked separately (#4978).
      const footnoteOwn = allSentences.find((x) =>
        x.sentence.text.includes("Terms under Amendment No. 2."),
      );
      expect(footnoteOwn).toBeDefined();
      expect(footnoteOwn?.frame?.notes).toBeUndefined();
    } finally {
      core.close();
    }
  });

  // protects=W-A gives the outside check each slide once per draw with chart axis titles and speaker notes, prevents cross-slide framing, and strips blocks the User left out or a Folder keeps inside; fails_when=slide 2 inherits slide 1's title, axis titles are missing, slides repeat per sentence, or left-out/walled words leak in `slides`
  test("W-A (slides): axis titles, speaker notes, slide isolation, left-out and walled suppression", async () => {
    // 1. Axis titles are included in chartLines directly.
    const lines = chartLines(
      barChartXml("3nm Good Dies", "Good dies per wafer (hundreds)", ["Q2"], ["3.9"], "Yield"),
    );
    expect(lines).toContain("Good dies per wafer (hundreds)");

    const { core, sources, folderId, pairingId, draws, waitEnded, endedCount } =
      await setupHarness();
    try {
      // Create a walled Folder with a secret Document for the wall-suppression check.
      const walledFolder = await core.createLibraryGroup({
        name: "SecretWall",
        description: "",
        keepInside: true,
      });
      const [walledDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "SecretSource.md", "Secret walled deal terms: 99.0.\n"),
      ]);
      if (!walledDoc) throw new Error("Missing walled doc");
      await core.assignDocumentGroup(walledDoc.id, walledFolder.id);

      const [deckDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Deck.pptx", deckWithSlidesAndChart()),
      ]);
      if (!deckDoc) throw new Error("Missing deck doc");
      await core.assignDocumentGroup(deckDoc.id, folderId);

      // Check the real .pptx deck end-to-end.
      let beforeEnded = endedCount();
      await core.checkItem({ item: { kind: "file", documentId: deckDoc.id } });
      await waitEnded(beforeEnded);

      expect(draws.length).toBeGreaterThan(0);
      const slide1Draw = draws.find((d) =>
        d.sentences.some((s) => s.text.includes("Enterprise bookings")),
      );
      expect(slide1Draw).toBeDefined();
      const s1 = slide1Draw?.slides?.["1"];
      expect(s1).toBeDefined();
      expect(s1).toContain("Q4 EMEA Revenue (USD millions)");
      expect(s1).toContain("Excludes renewals signed before October.");

      // Slide 2 is untitled: its frame points only to slide 2, with NO heading from Slide 1!
      const slide2Draw = draws.find((d) =>
        d.sentences.some((s) => s.text.includes("Engineering headcount")),
      );
      const s2Sentence = slide2Draw?.sentences.find((s) =>
        s.text.includes("Engineering headcount"),
      );
      const s2Frame = slide2Draw && s2Sentence ? frameFor(slide2Draw, s2Sentence) : undefined;
      expect(s2Frame).toEqual({ id: s2Frame?.id, slide: 2 });
      expect(slide2Draw?.slides?.["2"]).toContain("Engineering headcount stood at 48.");
      expect(slide2Draw?.slides?.["2"]).not.toContain("Q4 EMEA Revenue");

      // Slide 3 includes the chart's axis unit and callout box!
      const slide3Draw = draws.find((d) => d.sentences.some((s) => s.text.includes("Q2: 3.9")));
      expect(slide3Draw?.slides?.["3"]).toContain("Good dies per wafer (hundreds)");
      expect(slide3Draw?.slides?.["3"]).toContain("Pre-burn-in estimates only.");
      expect(slide3Draw?.how).toContain("When `slides` is included");

      // 2. Left-out and walled suppression on a slide check doc: copy the deck's slides and
      // blocks into a Mind, mark one Slide 1 block left-out and attach a walled chip to another.
      const deckClient = await connectToFileCheck(core, deckDoc.id);
      const deckVerification = verificationOf(deckClient.doc);
      expect(deckVerification?.slides?.["1"]).toBeDefined();
      const slideMind = await core.createMind({ title: "Deck Copy", folderId });
      const mindClient = await connectToMind(core, slideMind.id);
      const blockIds = {
        title: randomUUID(),
        open: randomUUID(),
        leftOut: randomUUID(),
        leftOutTable: randomUUID(),
        walled: randomUUID(),
      };
      writeMind(mindClient, [
        {
          type: "heading",
          attrs: { id: blockIds.title, level: 2 },
          content: [{ type: "text", text: "Q4 EMEA Revenue (USD millions)" }],
        },
        {
          type: "paragraph",
          attrs: { id: blockIds.open },
          content: [{ type: "text", text: "Enterprise bookings reached 24.0." }],
        },
        {
          type: "paragraph",
          attrs: { id: blockIds.leftOut, [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
          content: [{ type: "text", text: "Confidential partner rebate stood at 3.5." }],
        },
        {
          type: "table",
          attrs: { id: blockIds.leftOutTable, [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Private fee" }] },
                  ],
                },
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "2" }] }],
                },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { id: blockIds.walled },
          content: [
            { type: "text", text: "Secret internal forecast stood at 99.0." },
            {
              type: DOCUMENT_CHIP_NODE,
              attrs: { documentId: walledDoc.id, documentName: walledDoc.name },
            },
          ],
        },
      ]);
      mindClient.doc.transact(() => {
        if (!deckVerification) return;
        const origSlide1 = deckVerification.slides?.["1"] ?? "";
        const withTableBox = origSlide1.replace(
          "\n[speaker notes]",
          "\n[middle left] Private fee | 2\n[speaker notes]",
        );
        writeVerification(mindClient.doc.getMap(MIND_SETTINGS_FIELD), {
          ...deckVerification,
          slides: {
            ...deckVerification.slides,
            "1": withTableBox,
          },
          pages: {
            [blockIds.title]: 1,
            [blockIds.open]: 1,
            [blockIds.leftOut]: 1,
            [blockIds.leftOutTable]: 1,
            [blockIds.walled]: 1,
          },
        });
      });
      await mindClient.settled();

      draws.length = 0;
      beforeEnded = endedCount();
      await core.checkWithOwnAi(slideMind.id, pairingId);
      await waitEnded(beforeEnded);

      const filteredDraw = draws.find((d) =>
        d.sentences.some((s) => s.text.includes("Enterprise bookings")),
      );
      const filteredS1 = filteredDraw?.slides?.["1"];
      expect(filteredS1).toBeDefined();
      expect(filteredS1).toContain("Q4 EMEA Revenue (USD millions)");
      expect(filteredS1).toContain("Enterprise bookings reached 24.0.");
      expect(filteredS1).toContain("Excludes renewals signed before October.");
      expect(filteredS1).not.toContain("Confidential partner rebate");
      expect(filteredS1).not.toContain("Private fee");
      expect(filteredS1).not.toContain("Secret internal forecast");
    } finally {
      core.close();
    }
  });

  // protects=a one-sentence Note check shares `before`, `sectionOpening`, `tableNote`, and `notes` with whole-file checks, and stored results from earlier versions do not turn stale; fails_when=a narrow Note check misses framing fields or a previously supported file/Note result becomes needs-recheck
  test("one-sentence Note check shares frames, and stored pre-change results do not turn stale", async () => {
    const quote =
      "Rotterdam throughput reached 10.2 million TEU and soybean yield reached 4.6 tonnes.";
    const { core, sources, folderId, draws, resetDraws, waitEnded, endedCount } =
      await setupHarness(quote);
    try {
      // 1. Note with a heading, opening paragraph, table with under-table note, footnote, and asterisk note.
      const mind = await core.createMind({ title: "Port Notes", folderId });
      const client = await connectToMind(core, mind.id);
      const bodyId = randomUUID();
      const prevId = randomUUID();
      const targetId = randomUUID();
      writeMind(client, [
        {
          type: "heading",
          attrs: { id: randomUUID(), level: 2 },
          content: [{ type: "text", text: "Regional Review" }],
        },
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [{ type: "text", text: "All metrics exclude transshipment." }],
        },
        {
          type: "paragraph",
          attrs: { id: prevId },
          content: [{ type: "text", text: "North terminal review completed in Q3." }],
        },
        {
          type: "paragraph",
          attrs: { id: targetId },
          content: [{ type: "text", text: "It handled 10.2 million TEU*." }],
        },
        {
          type: "paragraph",
          attrs: { id: bodyId },
          content: [{ type: "text", text: "* Verified port authority tally." }],
        },
      ]);
      await client.settled();

      resetDraws();
      const narrowNote = await core.checkSentences({
        requestId: randomUUID(),
        mindId: mind.id,
        from: { blockId: targetId, offset: 0 },
        to: { blockId: targetId, offset: "It handled 10.2 million TEU*.".length },
        action: "check-against-documents",
      });
      expect(narrowNote).toMatchObject({ kind: "checked" });
      expect(draws).toHaveLength(1);
      const noteDraw = draws[0];
      const sent = noteDraw?.sentences[0];
      expect(sent?.before).toBe("North terminal review completed in Q3.");
      const f = noteDraw && sent ? frameFor(noteDraw, sent) : undefined;
      expect(f?.heading).toBe("Regional Review");
      expect(f?.sectionOpening).toBe("All metrics exclude transshipment.");
      expect(f?.notes).toBe("* Verified port authority tally.");

      // 2. Stored results on both Note and checked Word file stay standing (never stale).
      const docx = wordFile({
        body:
          paragraph("European Ports", { style: "Heading1" }) +
          paragraph("All figures exclude transshipment.") +
          table([
            ["Port", "Throughput"],
            ["Rotterdam", "10.2"],
          ]) +
          paragraph("Note: Millions of TEU.") +
          wordFootnoted("Soybean yield reached 4.6 tonnes*", 1, ".") +
          paragraph("* Irrigated parcels only."),
        footnotes: wordFootnoteDef(1, "Measured at standard moisture."),
      });
      const [fileDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "StandingCheck.docx", docx),
      ]);
      if (!fileDoc) throw new Error("Missing fileDoc");
      await core.assignDocumentGroup(fileDoc.id, folderId);

      const beforeEnded = endedCount();
      await core.checkItem({ item: { kind: "file", documentId: fileDoc.id } });
      await waitEnded(beforeEnded);

      const fileClient = await connectToFileCheck(core, fileDoc.id);
      const docs = await core.listDocuments();
      const versions = new Map(docs.map((d) => [d.id, d.contentHash]));
      const { lines: fileLines } = await core.judgedWithNow(fileClient.targetId);
      const fileClaims = claimsOf(readMind(fileClient), {
        footing: "not-yet-known",
        versions,
        folderId,
        scope: mindScopeOf(fileClient.doc),
        judgedNow: new Map(Object.entries(fileLines)),
      }).claims;
      expect(fileClaims.length).toBeGreaterThan(0);
      expect(fileClaims.find((c) => c.check.text.includes("Rotterdam"))?.shown.state).toBe(
        "supported",
      );
      expect(fileClaims.find((c) => c.check.text.includes("Soybean"))?.shown.state).toBe(
        "supported",
      );
      expect(fileClaims.every((c) => c.shown.state !== "needs-recheck")).toBe(true);

      // Converting to a Note and editing the under-table note invalidates the newly recorded
      // Rotterdam verdict (which recorded `judgedWith.context`), while an older verdict without
      // `judgedWith.context` stays supported.
      const made = await core.editFileAsNote({ kind: "file", documentId: fileDoc.id });
      if (made.kind !== "opened") throw new Error(JSON.stringify(made));
      const madeClient = await connectToMind(core, made.mind.id);
      madeClient.doc.transact(() => {
        for (const node of madeClient.blocks.toArray()) {
          if (node instanceof Y.XmlElement && node.toString().includes("Note: Millions of TEU.")) {
            const text = node.get(0);
            if (text instanceof Y.XmlText) text.insert(text.length, " Updated.");
          }
        }
      });
      await madeClient.settled();
      const { lines: madeLinesAfter } = await core.judgedWithNow(made.mind.id);
      const madeClaimsAfter = claimsOf(readMind(madeClient), {
        footing: "not-yet-known",
        versions,
        folderId,
        scope: mindScopeOf(madeClient.doc),
        judgedNow: new Map(Object.entries(madeLinesAfter)),
      }).claims;
      const rotterdamAfter = madeClaimsAfter.find((c) => c.check.text.includes("Rotterdam"));
      expect(rotterdamAfter?.shown.state).toBe("needs-recheck");

      // On the narrow Note check (which delivered `sectionOpening` and `notes`):
      // editing the `*` note invalidates the new verdict.
      const { lines: noteLines } = await core.judgedWithNow(mind.id);
      const noteClaims = claimsOf(readMind(client), {
        footing: "not-yet-known",
        versions,
        folderId,
        scope: mindScopeOf(client.doc),
        judgedNow: new Map(Object.entries(noteLines)),
      }).claims;
      expect(noteClaims.length).toBe(1);
      expect(noteClaims[0]?.shown.state).toBe("supported");
      expect(noteClaims[0]?.check.judgedWith?.context).toBeDefined();
      expect(noteClaims[0]?.check.judgedWith?.sectionOpening).toBeDefined();

      client.doc.transact(() => {
        for (const node of client.blocks.toArray()) {
          if (node instanceof Y.XmlElement && node.getAttribute("id") === bodyId) {
            const text = node.get(0);
            if (text instanceof Y.XmlText) text.insert(text.length, " Revised.");
          }
        }
      });
      await client.settled();
      const { lines: noteLinesAfterEdit } = await core.judgedWithNow(mind.id);
      const noteClaimsAfterEdit = claimsOf(readMind(client), {
        footing: "not-yet-known",
        versions,
        folderId,
        scope: mindScopeOf(client.doc),
        judgedNow: new Map(Object.entries(noteLinesAfterEdit)),
      }).claims;
      expect(noteClaimsAfterEdit[0]?.shown.state).toBe("needs-recheck");

      // Remove the new keys from the stored mark (simulating a verdict recorded before this PR):
      // it stays supported across the same `*` note edit.
      client.doc.transact(() => {
        for (const found of markedSentences(client.blocks)) {
          if (!found.check.judgedWith) continue;
          const { context: _c, sectionOpening: _s, ...older } = found.check.judgedWith;
          markSentence(found.element, found.from, found.to, { ...found.check, judgedWith: older });
        }
      });
      await client.settled();
      const { lines: legacyNoteLines } = await core.judgedWithNow(mind.id);
      const legacyNoteClaims = claimsOf(readMind(client), {
        footing: "not-yet-known",
        versions,
        folderId,
        scope: mindScopeOf(client.doc),
        judgedNow: new Map(Object.entries(legacyNoteLines)),
      }).claims;
      expect(legacyNoteClaims[0]?.shown.state).toBe("supported");
    } finally {
      core.close();
    }
  });
});
