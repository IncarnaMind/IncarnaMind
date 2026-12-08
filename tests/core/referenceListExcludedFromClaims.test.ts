import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { conversationToolsFor } from "../../src/core/agents/askedChecks";
import { promptOf } from "../../src/core/agents/noteRequestPrompt";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { checkableReferences } from "../../src/shared/referenceList";
import { referenceBlockIds } from "../../src/shared/referenceSkip";
import { writeVerification } from "../../src/shared/verification";

function addBlock(
  blocks: Y.XmlFragment,
  kind: "heading" | "paragraph",
  id: string,
  text: string,
): void {
  const el = createYElement({
    type: kind,
    attrs: {
      [BLOCK_ID_ATTRIBUTE]: id,
      ...(kind === "heading" ? { level: 1 } : {}),
    },
    content: [{ type: "text", text }],
  });
  blocks.insert(blocks.length, [el]);
}

describe("reference list entries are excluded from file claim checking (#4226)", () => {
  test("an 80-reference paper counts only its body sentences, leaving reference entries out", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pages: Record<string, number> = {};

    addBlock(blocks, "heading", "b-title", "Comprehensive Synthesis of Coastal Sediment Transport");
    pages["b-title"] = 1;
    addBlock(
      blocks,
      "paragraph",
      "b-body-1",
      "In 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.",
    );
    pages["b-body-1"] = 1;
    addBlock(
      blocks,
      "paragraph",
      "b-body-2",
      "Tidal sediment flux rose by 14 percent across the northern basin.",
    );
    pages["b-body-2"] = 1;

    addBlock(blocks, "paragraph", "b-ref-head", "References");
    pages["b-ref-head"] = 2;
    for (let i = 1; i <= 80; i++) {
      const id = `b-ref-${i}`;
      addBlock(
        blocks,
        "paragraph",
        id,
        `[${i}] Aldridge, A. (${2000 + (i % 24)}). Coastal Sediment Record ${i}. Coast. Sci. doi:10.5555/cr.${i}`,
      );
      pages[id] = 2 + Math.floor((i - 1) / 20);
    }

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-paper",
      documentName: "Coastal Sediment 80 References.pdf",
      pages,
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toEqual(["b-body-1", "b-body-2"]);
    expect(sentences).toHaveLength(2);
  });

  test("a verified paper without a reference list is unchanged", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-1", "Harbour Report");
    addBlock(blocks, "paragraph", "b-2", "Berth 1 handled 511 vessels in 2025.");
    addBlock(blocks, "paragraph", "b-3", "Revenue reached $17 million in Q4.");

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-plain",
      documentName: "Harbour Report.pdf",
      pages: { "b-1": 1, "b-2": 1, "b-3": 1 },
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toEqual(["b-2", "b-3"]);
  });

  test("keeps plain factual prose under a Literature heading eligible for claim checking", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-lit", "Literature");
    addBlock(
      blocks,
      "paragraph",
      "b-prose",
      "In 2025, tidal sediment flux rose by 14 percent across the northern basin.",
    );

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-lit",
      documentName: "Basin Review.pdf",
      pages: { "b-lit": 1, "b-prose": 1 },
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toEqual(["b-prose"]);
  });

  test("keeps Chinese prose after a Chinese reference list eligible for claim checking", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-h", "参考文献");
    addBlock(
      blocks,
      "paragraph",
      "b-r1",
      "[1] 张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.",
    );
    addBlock(blocks, "paragraph", "b-r2", "[2] 王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.");
    addBlock(blocks, "paragraph", "b-prose", "我们认为青港明年应当升级岸电设备。");

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-zh-ref",
      documentName: "青港报告.pdf",
      pages: { "b-h": 1, "b-r1": 1, "b-r2": 1, "b-prose": 1 },
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toEqual(["b-prose"]);
  });

  test("keeps prose under Literature when a later References list has real entries", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-lit", "Literature");
    addBlock(
      blocks,
      "paragraph",
      "b-prose",
      "Previous studies in 2020 measured 511 vessels at Berth 1.",
    );
    addBlock(blocks, "heading", "b-ref", "References");
    addBlock(
      blocks,
      "paragraph",
      "b-r1",
      "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
    );

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-lit-ref",
      documentName: "Review.pdf",
      pages: { "b-lit": 1, "b-prose": 1, "b-ref": 2, "b-r1": 2 },
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toEqual(["b-prose"]);
  });

  test("keeps prose directly under References even when a real entry follows", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-ref", "References");
    addBlock(blocks, "paragraph", "b-prose", "The 2020 harbour figures come from public filings.");
    addBlock(
      blocks,
      "paragraph",
      "b-r1",
      "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
    );

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-ref-prose",
      documentName: "Filings.pdf",
      pages: { "b-ref": 1, "b-prose": 1, "b-r1": 1 },
      claims: null,
      comments: false,
    });

    const sentences = everySentence(blocks);
    expect(sentences.map((s) => s.blockId)).toContain("b-prose");
  });

  test("keeps plain paragraphs, numbered recommendations, lowercase tails, and author-led prose after numbered references", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-ref", "References");
    addBlock(
      blocks,
      "paragraph",
      "b-r1",
      "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
    );
    addBlock(
      blocks,
      "paragraph",
      "b-r2",
      "[2] Baker, B. (2018). Tidal Basin Metrics. Ocean Journal, 9(1), 11-28.",
    );
    addBlock(blocks, "paragraph", "b-plain", "Harbour throughput exceeded forecasts in 2024.");
    addBlock(
      blocks,
      "paragraph",
      "b-rec",
      "1. Recommendation: upgrade Berth 1 shore power in 2025.",
    );
    addBlock(
      blocks,
      "paragraph",
      "b-lower",
      "however Berth 2 still requires dredging before winter.",
    );
    addBlock(
      blocks,
      "paragraph",
      "b-smith",
      "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.",
    );

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-after-numbered",
      documentName: "AfterNumbered.pdf",
      pages: {
        "b-ref": 1,
        "b-r1": 1,
        "b-r2": 1,
        "b-plain": 2,
        "b-rec": 2,
        "b-lower": 2,
        "b-smith": 2,
      },
      claims: null,
      comments: false,
    });

    const ids = [...new Set(everySentence(blocks).map((s) => s.blockId))];
    expect(ids).toEqual(["b-plain", "b-rec", "b-lower", "b-smith"]);
  });

  test("keeps author-led prose sentence after author-year references eligible in English and Chinese", () => {
    const skippedEn = referenceBlockIds([
      { id: "h", heading: true, text: "References" },
      { id: "r1", heading: false, text: "Cole, M. (2019). Widgets and the tide. Coast News." },
      {
        id: "p1",
        heading: false,
        text: "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.",
      },
    ]);
    expect(skippedEn.has("r1")).toBe(true);
    expect(skippedEn.has("p1")).toBe(false);

    const skippedZh = referenceBlockIds([
      { id: "h", heading: true, text: "参考文献" },
      { id: "r1", heading: false, text: "王五. 海岸小部件研究[N]. 海岸日报, 2020-05-01(3)." },
      { id: "p1", heading: false, text: "我们认为青港明年应当升级岸电设备。" },
    ]);
    expect(skippedZh.has("r1")).toBe(true);
    expect(skippedZh.has("p1")).toBe(false);
  });

  test("preserves single-word venue continuations (Nature) and wrapped DOI tails without dropping following entries", () => {
    const blocks = [
      { id: "b-body", heading: false, text: "In 2025 Alderwick Berth 1 handled 511 vessels." },
      { id: "b-h", heading: true, text: "References" },
      { id: "b-r1", heading: false, text: "Cole, M. (2019). Widgets and the tide." },
      { id: "b-venue", heading: false, text: "Nature" },
      {
        id: "b-r2",
        heading: false,
        text: "Smith, J. (2014). Harbour sediment transport. Marine Geology. https://doi.org/10.1016/j.margeo.",
      },
      { id: "b-doi-tail", heading: false, text: "2014.09.003" },
      {
        id: "b-r3",
        heading: false,
        text: "Jones, K. (2021). Coastal currents in winter. Ocean Science. doi:10.5555/winter.2021",
      },
    ];
    const refs = checkableReferences(blocks);
    expect(refs).toHaveLength(3);
    expect(refs[0]?.text).toContain("Nature");

    const skipped = referenceBlockIds(blocks);
    expect(skipped.has("b-r1")).toBe(true);
    expect(skipped.has("b-venue")).toBe(true);
    expect(skipped.has("b-r2")).toBe(true);
    expect(skipped.has("b-doi-tail")).toBe(true);
    expect(skipped.has("b-r3")).toBe(true);
    expect(skipped.has("b-body")).toBe(false);
  });
});

describe("non-sealed own-AI clients omit check_this_note so they do not waste a round-trip (#4226)", () => {
  test("conversationToolsFor omits check_this_note for non-sealed clients and keeps it for sealed clients", () => {
    expect(conversationToolsFor("goose")).not.toContain("check_this_note");
    expect(conversationToolsFor("gemini-cli")).not.toContain("check_this_note");
    expect(conversationToolsFor("claude-code")).toContain("check_this_note");
    expect(conversationToolsFor("codex")).toContain("check_this_note");
    expect(conversationToolsFor("opencode")).toContain("check_this_note");
  });

  test("promptOf instructs check_this_note only when wholeNoteCheck is enabled", () => {
    const sealed = promptOf(
      "Notes",
      "mind-1",
      "Check this note",
      "",
      "",
      null,
      "English",
      false,
      null,
      false,
      true,
    );
    const nonSealed = promptOf(
      "Notes",
      "mind-1",
      "Check this note",
      "",
      "",
      null,
      "English",
      false,
      null,
      false,
      false,
    );
    expect(sealed).toContain("check_this_note");
    expect(nonSealed).not.toContain("check_this_note");
    expect(nonSealed).toContain("check_mind_yourself");
  });
});
