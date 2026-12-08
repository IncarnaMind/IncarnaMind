import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { conversationToolsFor } from "../../src/core/agents/askedChecks";
import { promptOf } from "../../src/core/agents/noteRequestPrompt";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { everySentence } from "../../src/core/answers/checks/sentences";
import { BLOCK_ID_ATTRIBUTE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core/api";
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
