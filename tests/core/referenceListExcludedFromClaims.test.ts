import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { conversationToolsFor } from "../../src/core/agents/askedChecks";
import { promptOf } from "../../src/core/agents/noteRequestPrompt";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { checkableReferences } from "../../src/shared/referenceList";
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

describe("prose around reference headings stays checked (guard for #4244)", () => {
  test("keeps plain factual prose under a Literature heading eligible for claim checking", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);

    addBlock(blocks, "heading", "b-lit", "Literature");
    addBlock(
      blocks,
      "paragraph",
      "b-p1",
      "In 2024 the harbour authority reported 511 vessel arrivals at Berth 1.",
    );
    addBlock(
      blocks,
      "paragraph",
      "b-p2",
      "Total annual revenue from coastal freight reached $17 million in 2025.",
    );
    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-lit",
      documentName: "Review.pdf",
      pages: { "b-lit": 1, "b-p1": 1, "b-p2": 1 },
      claims: null,
      comments: false,
    });

    const ids = [...new Set(everySentence(blocks).map((s) => s.blockId))];
    expect(ids).toEqual(["b-p1", "b-p2"]);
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
      documentName: "中文报告.pdf",
      pages: { "b-h": 1, "b-r1": 1, "b-r2": 1, "b-prose": 2 },
      claims: null,
      comments: false,
    });

    const ids = [...new Set(everySentence(blocks).map((s) => s.blockId))];
    expect(ids).toContain("b-prose");
  });

  test("keeps prose under Literature and directly under References eligible when real entries follow", () => {
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    addBlock(blocks, "heading", "b-lit", "Literature");
    addBlock(
      blocks,
      "paragraph",
      "b-lit-prose",
      "Previous studies in 2020 measured 511 vessels at Berth 1.",
    );
    addBlock(blocks, "heading", "b-ref", "References");
    addBlock(
      blocks,
      "paragraph",
      "b-ref-prose",
      "The following sources were verified against the 2025 maritime register.",
    );
    addBlock(
      blocks,
      "paragraph",
      "b-r1",
      "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
    );
    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-lit-ref",
      documentName: "LitAndRef.pdf",
      pages: { "b-lit": 1, "b-lit-prose": 1, "b-ref": 2, "b-ref-prose": 2, "b-r1": 2 },
      claims: null,
      comments: false,
    });

    const ids = [...new Set(everySentence(blocks).map((s) => s.blockId))];
    expect(ids).toContain("b-lit-prose");
    expect(ids).toContain("b-ref-prose");
  });

  test("keeps plain paragraphs, numbered recommendations, lowercase tails, and author-led prose checked", () => {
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
      "[2] Bhatia, B. (2004). Harbour Dredging Survey. Ocean Journal, 8(1), 10-22.",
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
    addBlock(
      blocks,
      "paragraph",
      "b-jsmith",
      "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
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
        "b-jsmith": 2,
      },
      claims: null,
      comments: false,
    });

    const ids = [...new Set(everySentence(blocks).map((s) => s.blockId))];
    for (const expected of ["b-plain", "b-rec", "b-lower", "b-smith", "b-jsmith"]) {
      expect(ids).toContain(expected);
    }
  });

  test("checkableReferences preserves wrapped multi-line venue continuations", () => {
    const refs = checkableReferences([
      { id: "h", heading: true, text: "References" },
      {
        id: "r1",
        heading: false,
        text: "Cole, M. (2019). Widgets and the tide. Journal of Maritime",
      },
      { id: "r1c", heading: false, text: "Springer," },
      {
        id: "r2",
        heading: false,
        text: "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
      },
      {
        id: "r3",
        heading: false,
        text: "Jones, K. (2021). Coastal currents in winter. Ocean Science. doi:10.5555/winter.2021",
      },
    ]);
    expect(refs).toHaveLength(3);
  });
});

describe("conversationToolsFor includes check_this_note for Note-conversation clients (#4226, #4213)", () => {
  test("conversationToolsFor includes check_this_note for Note-conversation clients and omits it for others", () => {
    expect(conversationToolsFor("goose")).toContain("check_this_note");
    expect(conversationToolsFor("gemini-cli")).toContain("check_this_note");
    expect(conversationToolsFor("antigravity")).toContain("check_this_note");
    expect(conversationToolsFor("claude-code")).toContain("check_this_note");
    expect(conversationToolsFor("codex")).toContain("check_this_note");
    expect(conversationToolsFor("opencode")).toContain("check_this_note");
    expect(conversationToolsFor("custom-acp")).not.toContain("check_this_note");
    expect(conversationToolsFor("claude-desktop")).not.toContain("check_this_note");
    expect(conversationToolsFor("other")).not.toContain("check_this_note");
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
