/**
 * Result-bound fitting for slide context, colon-ending section openings, and post-fit delivery
 * tracking:
 * - Oversized slides never push their own lines to `too-long` / Not checked, even at the smallest
 *   connected-program limit (`ANTIGRAVITY_RESULT_BYTES = 10_000`): chart points shorten first
 *   (keeping title, axes, series names, first points and "…"), then speaker notes, then the slide
 *   as a whole.
 * - A section's opening paragraph ending in ":" or "：" is a list lead-in, not section framing,
 *   and is left out without falling through to the next paragraph.
 * - Delivered `before` and `sectionOpening` are recorded AFTER fitting, so context dropped to fit
 *   never rejects a report or marks a landed verdict stale when edited.
 */
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type {
  AgentCheckFrame,
  AgentCheckSentence,
  AgentCheckTask,
  AgentReported,
} from "../../src/core/agents/access/checkTypes";
import { slideCandidates } from "../../src/core/agents/access/slideFit";
import { ANTIGRAVITY_RESULT_BYTES, resultBoundFor } from "../../src/core/agents/hostResultLimits";
import { resultFits } from "../../src/core/agents/resultBound";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { ALL_SHARED_ID } from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { mindScopeOf } from "../../src/shared/mindScope";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind } from "../helpers/mindClient";
import { heading, note, readMind, writeMind } from "../helpers/minds";
import { called, type Given, mindIdOf, runner } from "../helpers/ownRunShared";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../helpers/pptx";
import { escapeXml, paragraph, wordFile } from "../helpers/word";

const AGY_BOUND = resultBoundFor("antigravity");
const CHART_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const PPTX_NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function multiSeriesDailyChartXml(
  title: string,
  catAxisTitle: string,
  valAxisTitle: string,
  days: number,
  seriesNames: readonly string[],
): string {
  const start = Date.UTC(2025, 0, 1);
  const dates = Array.from({ length: days }, (_, i) =>
    new Date(start + i * 86_400_000).toISOString().slice(0, 10),
  );
  const pts = (arr: readonly string[]) =>
    `<c:ptCount val="${arr.length}"/>${arr.map((v, i) => `<c:pt idx="${i}"><c:v>${escapeXml(v)}</c:v></c:pt>`).join("")}`;
  const catXml = `<c:cat><c:strRef><c:f>Data!$A$2:$A$${days + 1}</c:f><c:strCache>${pts(dates)}</c:strCache></c:strRef></c:cat>`;
  const seriesXml = seriesNames
    .map((name, idx) => {
      const vals = Array.from({ length: days }, (_, d) => String(100 + idx * 25 + (d % 40)));
      return (
        `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/>` +
        `<c:tx><c:strRef><c:f>Data!$B$1</c:f><c:strCache>${pts([name])}</c:strCache></c:strRef></c:tx>` +
        catXml +
        `<c:val><c:numRef><c:f>Data!$B$2:$B$${days + 1}</c:f><c:numCache><c:formatCode>0</c:formatCode>${pts(vals)}</c:numCache></c:numRef></c:val></c:ser>`
      );
    })
    .join("");
  return (
    `${XML_HEAD}<c:chartSpace xmlns:c="${CHART_NS}" ${PPTX_NS}><c:chart>` +
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
    `<c:plotArea><c:lineChart>${seriesXml}<c:axId val="1"/><c:axId val="2"/></c:lineChart>` +
    `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/>` +
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(catAxisTitle)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
    `<c:crossAx val="2"/></c:catAx>` +
    `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/>` +
    `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(valAxisTitle)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` +
    `<c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`
  );
}

function heavySlidesDeck(seriesCount = 4, noteParagraphs = 200): Buffer {
  const seriesNames = ["North", "South", "East", "West", "Central", "Coastal"].slice(
    0,
    seriesCount,
  );
  const chartFrame =
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="457200" y="1200000"/><a:ext cx="6800000" cy="3000000"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="${CHART_NS}"><c:chart xmlns:c="${CHART_NS}" r:id="rChart"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const slide1Shapes =
    sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 300000, 8000000, 700000),
      body: txBody(para("Daily Regional Output 2025")),
    }) +
    sp({
      id: 3,
      name: "Body",
      ph: '<p:ph type="body" idx="1"/>',
      spPr: xfrm(457200, 1000000, 8000000, 800000),
      body: txBody(
        para("North region averaged 118 units per day across 2025.") +
          para("West region peaked in the fourth quarter."),
      ),
    }) +
    chartFrame;
  const notes1 =
    `${XML_HEAD}<p:notes ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
    sp({
      id: 2,
      name: "Notes",
      ph: '<p:ph type="body" idx="1"/>',
      body: txBody(para("Excludes scheduled plant maintenance days.")),
    }) +
    `</p:spTree></p:cSld></p:notes>`;

  const slide2Shapes =
    sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 300000, 8000000, 700000),
      body: txBody(para("Annual Operations Briefing")),
    }) +
    sp({
      id: 3,
      name: "Body",
      ph: '<p:ph type="body" idx="1"/>',
      spPr: xfrm(457200, 1100000, 8000000, 2000000),
      body: txBody(
        para("Fleet availability stood at 96.4% in 2025.") +
          para("Depot staffing rose by 14 engineers."),
      ),
    });
  const longNoteParagraphs = Array.from(
    { length: noteParagraphs },
    (_, i) =>
      `Speaker briefing note ${i + 1}: operational telemetry confirmed steady throughput across all regional terminals during shift ${i + 1}.`,
  );
  expect(longNoteParagraphs.join("\n").length).toBeGreaterThan(20_000);
  const notes2 =
    `${XML_HEAD}<p:notes ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
    sp({
      id: 2,
      name: "Notes",
      ph: '<p:ph type="body" idx="1"/>',
      body: txBody(longNoteParagraphs.map((line) => para(line)).join("")),
    }) +
    `</p:spTree></p:cSld></p:notes>`;

  const boxLines = Array.from(
    { length: 90 },
    (_, i) =>
      `Appendix box line ${i + 1}: regional warehouse inspection checklist item ${i + 1} verified with compliance sign-off record ${1000 + i}.`,
  );
  expect(boxLines.join("\n").length).toBeGreaterThan(10_500);
  const slide3Shapes =
    sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 300000, 8000000, 700000),
      body: txBody(para("Dense Box Appendix")),
    }) +
    sp({
      id: 3,
      name: "Body",
      ph: '<p:ph type="body" idx="1"/>',
      spPr: xfrm(457200, 1100000, 8000000, 3500000),
      body: txBody(boxLines.map((line) => para(line)).join("")),
    });

  return pptxOf({
    slides: [
      {
        shapes: slide1Shapes,
        rels:
          rel("rChart", "chart", "../charts/chart1.xml") +
          rel("rNotes", "notesSlide", "../notesSlides/notesSlide1.xml"),
      },
      {
        shapes: slide2Shapes,
        rels: rel("rNotes", "notesSlide", "../notesSlides/notesSlide2.xml"),
      },
      { shapes: slide3Shapes },
    ],
    parts: [
      {
        name: "ppt/charts/chart1.xml",
        data: multiSeriesDailyChartXml(
          "Daily Output — Regional Comparison",
          "Date",
          "USD millions",
          365,
          seriesNames,
        ),
      },
      { name: "ppt/notesSlides/notesSlide1.xml", data: notes1 },
      { name: "ppt/notesSlides/notesSlide2.xml", data: notes2 },
    ],
  });
}

describe("check context bound fitting, colon openings, and post-fit delivery tracking", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=slide shortening order: chart points first (preserving title, axes, series names, first points, "…", and notes), then speaker notes, never mangling titles with em-dashes; fails_when=notes are dropped before chart points or a chart title containing " — " is truncated
  test("slideCandidates shortens chart points first, then speaker notes, keeping chart metadata intact", () => {
    const points = Array.from(
      { length: 40 },
      (_, i) => `2025-01-${String(i + 1).padStart(2, "0")}: ${100 + i}`,
    ).join(", ");
    const raw = [
      "[title, left 5%, top 6%, 87% wide, 14% high] Daily Output",
      "[chart, left 5%, top 21%, 87% wide, 43% high] Daily Output — USD millions",
      "  Date",
      "  USD millions",
      `  North — ${points}`,
      `  South — ${points}`,
      "[speaker notes]",
      "Important caveat: ".repeat(150),
    ].join("\n");
    const candidates = slideCandidates(raw);
    expect(candidates.length).toBeGreaterThan(4);

    // First candidate shortens chart points while preserving full speaker notes, title, axes, and series names.
    const first = candidates[0] ?? "";
    expect(first).toContain("Daily Output — USD millions");
    expect(first).toContain("  Date");
    expect(first).toContain("  USD millions");
    expect(first).toContain("  North — 2025-01-01: 100");
    expect(first).toContain("  South — 2025-01-01: 100");
    expect(first).toContain(", …");
    expect(first).toContain("[speaker notes]");
    expect(first).toContain("Important caveat: ".repeat(150));

    // Later candidates shorten speaker notes with "…" and then drop speaker notes while keeping slide boxes.
    const shortenedNoteIdx = candidates.findIndex(
      (each) =>
        each.includes("[speaker notes]") && !each.includes("Important caveat: ".repeat(150)),
    );
    const droppedNoteIdx = candidates.findIndex((each) => !each.includes("[speaker notes]"));
    expect(shortenedNoteIdx).toBeGreaterThan(0);
    expect(droppedNoteIdx).toBeGreaterThan(shortenedNoteIdx);
    expect(candidates[droppedNoteIdx]).toContain("[title,");
    expect(candidates[droppedNoteIdx]).toContain("Daily Output — USD millions");
  });

  // protects=oversized deck slides (365-day x 4-series chart, 20,000-char speaker notes, dense text boxes) never lose any line to too-long at ANTIGRAVITY_RESULT_BYTES across both direct MCP and button check paths; fails_when=any slide line is marked too-long or not-checked or any response exceeds ANTIGRAVITY_RESULT_BYTES
  test("365-day 4-series chart and 20,000-char speaker notes give every line a verdict at ANTIGRAVITY_RESULT_BYTES", async () => {
    // 1. Direct MCP check_mind_yourself at ANTIGRAVITY_RESULT_BYTES (10,000 B).
    const { core: directCore } = await startAgentsCore(
      checkingModel({}, []),
      {},
      { modelSetUp: false },
    );
    try {
      const sources = await createSourceFolder();
      const refPath = await writeSourceFile(sources, "Ref.md", "Annual operations reference.\n");
      const deckPath = await writeSourceFile(sources, "HeavyDeck.pptx", heavySlidesDeck());
      const [refDoc, deckDoc] = await addAndProcess(directCore, [refPath, deckPath]);
      if (!refDoc || !deckDoc) throw new Error("expected documents");
      const folder = await directCore.createLibraryGroup({ name: "HeavyDeck", description: "" });
      await directCore.assignDocumentGroup(refDoc.id, folder.id);
      await directCore.assignDocumentGroup(deckDoc.id, folder.id);
      await directCore.setAgentsEnabled(true);
      const { launch, pairing } = await directCore.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });

      const started = await directCore.checkItem({
        item: { kind: "file", documentId: deckDoc.id },
      });
      expect(started.kind).toBe("ask");
      const client = await connectToFileCheck(directCore, deckDoc.id);
      await directCore.askAgent({
        pairingId: pairing.id,
        mindId: client.targetId,
        ask: { kind: "check" },
      });
      const directAgent = await connectLegacyAgent(launch);
      const seenSlides = new Map<string, string>();
      const seenLines = new Set<string>();
      let sawDroppedSlide = false;
      const pullNext = async () => {
        let task: string | undefined;
        for (let step = 0; step < 15; step++) {
          const raw = await directAgent.callTool({
            name: "check_mind_yourself",
            arguments: {
              mindId: client.targetId,
              ...(task !== undefined && { task }),
            },
          });
          const text = resultText(raw);
          const bytes = Buffer.byteLength(text, "utf8");
          expect(bytes, `check_mind_yourself step ${step}`).toBeLessThanOrEqual(
            ANTIGRAVITY_RESULT_BYTES,
          );
          const parsed = JSON.parse(text) as AgentCheckTask;
          expect(resultFits(parsed, AGY_BOUND)).toBe(true);
          if (parsed.sentences.length === 0 && parsed.more) {
            task = parsed.task;
            continue;
          }
          return parsed;
        }
        throw new Error("check_mind_yourself rules loop did not terminate");
      };
      try {
        let batch: AgentCheckTask | AgentReported = await pullNext();
        for (let guard = 0; guard < 120; guard++) {
          if (batch.slides) {
            for (const [k, v] of Object.entries(batch.slides)) {
              if (!seenSlides.has(k)) seenSlides.set(k, v);
            }
          }
          if (!batch.sentences || batch.sentences.length === 0 || !batch.task) break;
          for (const s of batch.sentences) {
            seenLines.add(s.text);
            if (s.text.startsWith("Appendix box line ")) {
              const frame =
                s.frame !== undefined ? batch.frames?.find((f) => f.id === s.frame) : undefined;
              if (frame?.slide === undefined) sawDroppedSlide = true;
            }
          }
          const rawRep = await directAgent.callTool({
            name: "report_check",
            arguments: {
              mindId: client.targetId,
              task: batch.task,
              results: batch.sentences.map((s) => ({ n: s.n, verdict: "not found" })),
            },
          });
          const repText = resultText(rawRep);
          expect(Buffer.byteLength(repText, "utf8")).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
          const rep = JSON.parse(repText) as AgentReported;
          expect(resultFits(rep, AGY_BOUND)).toBe(true);
          if (rep.sentences && rep.sentences.length > 0 && rep.task) {
            batch = rep;
          } else if (rep.counts) {
            break;
          } else {
            batch = await pullNext();
          }
        }
      } finally {
        await directAgent.close();
      }

      await client.settled();
      const marks = markedSentences(client.blocks);
      expect(marks.length).toBeGreaterThan(250);
      const notChecked = marks.filter((m) => m.check.state === "not-checked");
      expect(notChecked, "no line on oversized slides may stay Not checked").toHaveLength(0);
      expect(seenLines.has("North region averaged 118 units per day across 2025.")).toBe(true);
      expect(seenLines.has("Fleet availability stood at 96.4% in 2025.")).toBe(true);
      expect(
        seenLines.has(
          "Appendix box line 1: regional warehouse inspection checklist item 1 verified with compliance sign-off record 1000.",
        ),
      ).toBe(true);

      // Slide 1 (365-day x 4-series chart): shortened chart points keep title, axes, series names, first points, "…", and short speaker note.
      const slide1 = seenSlides.get("1") ?? "";
      expect(slide1).toContain("Daily Output — Regional Comparison");
      expect(slide1).toContain("Date");
      expect(slide1).toContain("USD millions");
      expect(slide1).toContain("North\n  2025-01-01:");
      expect(slide1).toContain("South\n  2025-01-01:");
      expect(slide1).toContain("East\n  2025-01-01:");
      expect(slide1).toContain("West\n  2025-01-01:");
      expect(slide1).toContain(", …");
      expect(slide1).toContain("Excludes scheduled plant maintenance days.");

      // Slide 2 (20,000 chars of speaker notes): keeps slide title/body boxes and shortens speaker notes with "…".
      const slide2 = seenSlides.get("2") ?? "";
      expect(slide2).toContain("Annual Operations Briefing");
      expect(slide2).toContain("Fleet availability stood at 96.4% in 2025.");
      expect(slide2).toContain("[speaker notes]");
      expect(slide2).toContain("…");
      expect(slide2.length).toBeLessThan(ANTIGRAVITY_RESULT_BYTES);

      // Slide 3 (oversized plain text boxes): slide dropped as a whole so every line still got a verdict.
      expect(sawDroppedSlide).toBe(true);
    } finally {
      directCore.close();
    }

    // 2. Button check (checkItem with ownAi CLI runner) on slides exceeding the 32 KB default bound
    //    (365-day x 6-series chart ~42 KB + 35,000-char speaker notes): zero too-long / not-checked.
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const pull = async () => {
        let task: string | undefined;
        for (let step = 0; step < 15; step++) {
          const drawn = (
            await called(agent, "check_mind_yourself", {
              mindId,
              ...(task !== undefined && { task }),
            })
          ).given as Given & { more?: string };
          if (!drawn.sentences?.length && drawn.more) {
            task = drawn.task;
            continue;
          }
          return drawn;
        }
        throw new Error("button check rules loop did not terminate");
      };
      let drawn = await pull();
      for (let guard = 0; guard < 120; guard++) {
        if (!drawn.task || !drawn.sentences?.length) break;
        const results = drawn.sentences.map((sentence) => ({
          n: sentence.n,
          verdict: "not found",
        }));
        const next = (await called(agent, "report_check", { mindId, task: drawn.task, results }))
          .given as Given & { more?: string; counts?: unknown };
        if (next.counts) break;
        drawn = next.sentences?.length && next.task ? next : await pull();
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    let ended = 0;
    core.on("agents.ownCheck", () => ended++);
    try {
      const sources = await createSourceFolder();
      const refPath = await writeSourceFile(sources, "Ref.md", "Annual operations reference.\n");
      const deckPath2 = await writeSourceFile(
        sources,
        "HeavyDeckButton.pptx",
        heavySlidesDeck(6, 300),
      );
      const [refDoc2, deckDoc2] = await addAndProcess(core, [refPath, deckPath2]);
      if (!refDoc2 || !deckDoc2) throw new Error("expected second deck");
      const folder2 = await core.createLibraryGroup({ name: "HeavyDeckBtn", description: "" });
      await core.assignDocumentGroup(refDoc2.id, folder2.id);
      await core.assignDocumentGroup(deckDoc2.id, folder2.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });

      const beforeEnded = ended;
      await core.checkItem({ item: { kind: "file", documentId: deckDoc2.id } });
      await expect.poll(() => ended, { timeout: 60_000 }).toBeGreaterThanOrEqual(beforeEnded + 1);
      const client2 = await connectToFileCheck(core, deckDoc2.id);
      await client2.settled();
      const marks2 = markedSentences(client2.blocks);
      expect(marks2.length).toBeGreaterThan(350);
      expect(marks2.filter((m) => m.check.state === "not-checked")).toHaveLength(0);
    } finally {
      core.close();
    }
  }, 120_000);

  // protects=a section opening ending in ":" or "：" is a lead-in to its own list, not section framing, and never carries onto a later list or falls through to the next paragraph; fails_when=the first list's lead-in is sent as sectionOpening to the second list's items
  test("colon-ending opening paragraphs (English ':' and Chinese '：') are omitted as sectionOpening across draws", async () => {
    const draws: { sentences: AgentCheckSentence[]; frames: AgentCheckFrame[] }[] = [];
    let ended = 0;
    const { adapter: ownAi } = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      let drawn = (await called(agent, "check_mind_yourself", { mindId })).given as Given & {
        frames?: AgentCheckFrame[];
      };
      while (drawn.task && drawn.sentences?.length) {
        draws.push({
          sentences: drawn.sentences as AgentCheckSentence[],
          frames: drawn.frames ?? [],
        });
        const results = drawn.sentences.map((s) => ({ n: s.n, verdict: "not found" }));
        drawn = (await called(agent, "report_check", { mindId, task: drawn.task, results }))
          .given as typeof drawn;
      }
      return { kind: "finished", reply: "" };
    });

    const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
    core.on("agents.ownCheck", () => ended++);
    try {
      const sources = await createSourceFolder();
      const refPath = await writeSourceFile(sources, "Ref.md", "Product line performance.\n");
      const enList1 = Array.from({ length: 24 }, (_, i) =>
        paragraph(`Declined product line ${i + 1} recorded output of ${10 + i} million units.`),
      ).join("");
      const enList2 = Array.from({ length: 8 }, (_, i) =>
        paragraph(`Grew product line ${i + 1} recorded output of ${50 + i} million units.`),
      ).join("");
      const zhList1 = Array.from({ length: 24 }, (_, i) =>
        paragraph(`下降产品线第${i + 1}项产量为${10 + i}万件。`),
      ).join("");
      const zhList2 = Array.from({ length: 8 }, (_, i) =>
        paragraph(`增长产品线第${i + 1}项产量为${50 + i}万件。`),
      ).join("");
      const docx = wordFile({
        body:
          paragraph("Product lines", { style: "Heading1" }) +
          paragraph("The following product lines declined in 2024:") +
          enList1 +
          paragraph("The following product lines grew in 2025:") +
          enList2 +
          paragraph("产品线变化", { style: "Heading1" }) +
          paragraph("以下产品线在2024年下降：") +
          zhList1 +
          paragraph("以下产品线在2025年增长：") +
          zhList2,
      });
      const draftPath = await writeSourceFile(sources, "TwoLists.docx", docx);
      const [refDoc, draftDoc] = await addAndProcess(core, [refPath, draftPath]);
      if (!refDoc || !draftDoc) throw new Error("expected documents");
      const folder = await core.createLibraryGroup({ name: "Lists", description: "" });
      await core.assignDocumentGroup(refDoc.id, folder.id);
      await core.assignDocumentGroup(draftDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      await core.checkItem({ item: { kind: "file", documentId: draftDoc.id } });
      await expect.poll(() => ended, { timeout: 60_000 }).toBeGreaterThanOrEqual(1);

      expect(draws.length).toBeGreaterThan(2);
      // Confirm list 2 items were drawn in later draws and never received list 1's colon lead-in (or any fallback paragraph) as sectionOpening.
      const sawEnList2 = draws.some((d) =>
        d.sentences.some((s) => s.text.includes("Grew product line 1")),
      );
      const sawZhList2 = draws.some((d) =>
        d.sentences.some((s) => s.text.includes("增长产品线第1项")),
      );
      expect(sawEnList2).toBe(true);
      expect(sawZhList2).toBe(true);
      for (const draw of draws) {
        for (const frame of draw.frames) {
          expect(frame.sectionOpening).toBeUndefined();
        }
      }
    } finally {
      core.close();
    }
  }, 60_000);

  // protects=delivered before and sectionOpening are reconciled AFTER result-bound fitting so dropped context never rejects a report or persists a stale judgedWith.sectionOpening; fails_when=fitting drops before or sectionOpening but deliveredContext still tracks the pre-fit values
  test("reconciles delivered before and sectionOpening after fitting when bound drops them", async () => {
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    try {
      const sources = await createSourceFolder();
      const refPath = await writeSourceFile(sources, "Ref.md", "Harbour throughput log.\n");
      const [refDoc] = await addAndProcess(core, [refPath]);
      if (!refDoc) throw new Error("expected ref");
      const folder = await core.createLibraryGroup({ name: "Reconcile", description: "" });
      await core.assignDocumentGroup(refDoc.id, folder.id);
      await core.setAgentsEnabled(true);
      const { launch, pairing } = await core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });

      const created = await core.createMind({ title: "Borderline Fit Note", folderId: folder.id });
      const client = await connectToMind(core, created.id);
      const openingText =
        "All throughput figures in this section represent audited calendar-year totals across North Sea regional port terminals measured in metric tonnes excluding coastal barge transshipments, seasonal harbour maintenance closures, and winter ice-clearance vessel adjustments.";
      const prevSentence =
        "Previous baseline entry recorded 410 tonnes in March across the outer container quay and inner bulk berth under standard seasonal dispatch reporting rules for regional marine cargo.";
      // Sized so that alone (~8,750 B + ~1,020 B envelope = ~9,770 B) fits inside
      // ANTIGRAVITY_RESULT_BYTES (10,000 B) ONLY after both `before` (~190 B) and
      // `sectionOpening` (~275 B) are dropped.
      const filler = "port terminal ledger record verified under quarterly audit review, ".repeat(
        130,
      );
      const borderline = `Borderline entry: ${filler}total stood at 920 tonnes.`;
      expect(Buffer.byteLength(borderline, "utf8")).toBeGreaterThan(8_650);
      expect(Buffer.byteLength(borderline, "utf8")).toBeLessThan(8_850);

      writeMind(client, [
        heading(2, "Regional Throughput"),
        note(openingText),
        note(prevSentence),
        note(borderline),
        note("Closing note: 12 tonnes."),
      ]);
      await client.settled();
      await core.askAgent({
        pairingId: pairing.id,
        mindId: created.id,
        ask: { kind: "check" },
      });

      const agent = await connectLegacyAgent(launch);
      let borderlineTask: string | null = null;
      let borderlineN: number | null = null;
      let sawDroppedOptional = false;
      const pullNote = async () => {
        let task: string | undefined;
        for (let step = 0; step < 15; step++) {
          const raw = await agent.callTool({
            name: "check_mind_yourself",
            arguments: {
              mindId: created.id,
              ...(task !== undefined && { task }),
            },
          });
          const parsed = JSON.parse(resultText(raw)) as AgentCheckTask;
          if (parsed.sentences.length === 0 && parsed.more) {
            task = parsed.task;
            continue;
          }
          return parsed;
        }
        throw new Error("note check rules loop did not terminate");
      };
      try {
        let batch: AgentCheckTask | AgentReported = await pullNote();
        for (let guard = 0; guard < 15; guard++) {
          if (!batch.sentences || batch.sentences.length === 0 || !batch.task) break;
          const hit = batch.sentences.find((s) => s.text.startsWith("Borderline entry:"));
          if (hit) {
            borderlineTask = batch.task;
            borderlineN = hit.n;
            const frame =
              hit.frame !== undefined ? batch.frames?.find((f) => f.id === hit.frame) : undefined;
            expect(hit.before).toBeUndefined();
            expect(frame?.sectionOpening).toBeUndefined();
            sawDroppedOptional = true;

            // Edit the dropped preceding sentence BEFORE reporting: must NOT reject the borderline sentence!
            client.doc.transact(() => {
              for (const node of client.blocks.toArray()) {
                if (node instanceof Y.XmlElement && node.toString().includes(prevSentence)) {
                  const t = node.get(0);
                  if (t instanceof Y.XmlText) t.insert(t.length, " Updated before report.");
                }
              }
            });
            await client.settled();

            const reportRaw = await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: created.id,
                task: borderlineTask,
                results: [{ n: borderlineN, verdict: "not found" }],
              },
            });
            const reported = JSON.parse(resultText(reportRaw)) as AgentReported;
            expect(reported.marked).toBe(1);
            break;
          }
          const rawRep = await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: created.id,
              task: batch.task,
              results: batch.sentences.map((s) => ({ n: s.n, verdict: "not found" })),
            },
          });
          const rep = JSON.parse(resultText(rawRep)) as AgentReported;
          if (rep.counts) break;
          batch = rep.sentences && rep.sentences.length > 0 && rep.task ? rep : await pullNote();
        }
      } finally {
        await agent.close();
      }

      expect(sawDroppedOptional).toBe(true);
      const borderlineMark = markedSentences(client.blocks).find((m) =>
        m.check.text.startsWith("Borderline entry:"),
      );
      expect(borderlineMark?.check.state).toBe("unsupported");
      // Because sectionOpening was dropped during fitting, judgedWith.sectionOpening must NOT be persisted.
      expect(borderlineMark?.check.judgedWith?.sectionOpening).toBeUndefined();

      // Editing the section opening afterwards must NOT turn the borderline verdict into needs-recheck.
      client.doc.transact(() => {
        for (const node of client.blocks.toArray()) {
          if (node instanceof Y.XmlElement && node.toString().includes(openingText)) {
            const t = node.get(0);
            if (t instanceof Y.XmlText) t.insert(t.length, " Revised scope.");
          }
        }
      });
      await client.settled();
      const { lines } = await core.judgedWithNow(created.id);
      const claims = claimsOf(readMind(client), {
        footing: "not-yet-known",
        versions: new Map(),
        folderId: folder.id,
        scope: mindScopeOf(client.doc),
        judgedNow: new Map(Object.entries(lines)),
      }).claims;
      const borderlineClaim = claims.find((c) => c.check.text.startsWith("Borderline entry:"));
      expect(borderlineClaim?.shown.state).toBe("unsupported");
    } finally {
      core.close();
    }
  }, 60_000);
});
