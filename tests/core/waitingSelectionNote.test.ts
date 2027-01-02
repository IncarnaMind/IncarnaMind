import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createAgentAsk } from "../../src/core/agents/ask";
import { conversationFilesPromptOf } from "../../src/core/agents/conversationFilesPrompt";
import { namedNote } from "../../src/core/agents/proposals";
import {
  waitingSelectionAskLine,
  waitingSelectionPromptLine,
} from "../../src/core/agents/waitingSelectionNote";
import {
  BLOCK_ID_ATTRIBUTE,
  DOCUMENT_CHIP_NODE,
  GENERATED_MARK,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { markKeyOf } from "../../src/shared/markKeys";
import {
  outOfDateProposals,
  recordedTarget,
  recordProposalRequest,
} from "../../src/shared/proposals";

const REQ = "req-waiting-1";
const ORDINARY = "Ordinary lead paragraph.";
const OLD_REWRITE = "Old draft revenue was ten.";
const NEW_REWRITE = "New final revenue reached twelve.";
const ADDED_PARA = "Brand new closing paragraph.";
const REMOVED_PARA = "Paragraph proposed for removal.";

function fixtureDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.transact(() => {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const p0 = new Y.XmlElement("paragraph");
    const p1 = new Y.XmlElement("paragraph");
    const p2 = new Y.XmlElement("paragraph");
    const p3 = new Y.XmlElement("paragraph");
    const p4 = new Y.XmlElement("paragraph");
    const p5 = new Y.XmlElement("paragraph");
    blocks.insert(0, [p0, p1, p2, p3, p4, p5]);

    p0.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-ordinary");
    const t0 = new Y.XmlText();
    p0.insert(0, [t0]);
    t0.insert(0, ORDINARY);

    p1.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-rewritten");
    const ref1 = { id: "prop-rewrite", request: REQ, target: recordedTarget(OLD_REWRITE) };
    const t1 = new Y.XmlText();
    p1.insert(0, [t1]);
    t1.insert(0, OLD_REWRITE, { [markKeyOf(PROPOSAL_DELETE_MARK, ref1.id)]: ref1 });
    t1.insert(t1.length, NEW_REWRITE, {
      [markKeyOf(PROPOSAL_INSERT_MARK, ref1.id)]: ref1,
      [GENERATED_MARK]: {},
    });

    p2.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-added");
    p2.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prop-add",
      request: REQ,
      kind: "insert",
      target: recordedTarget(""),
    } as unknown as string);
    const t2 = new Y.XmlText();
    p2.insert(0, [t2]);
    t2.insert(0, ADDED_PARA, { [GENERATED_MARK]: {} });

    p3.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-removed");
    p3.setAttribute(PROPOSAL_ATTRIBUTE, {
      id: "prop-del",
      request: REQ,
      kind: "delete",
      target: recordedTarget(REMOVED_PARA),
    } as unknown as string);
    const t3 = new Y.XmlText();
    p3.insert(0, [t3]);
    t3.insert(0, REMOVED_PARA);

    // Left-out rewritten paragraph (ADR-0022: must never leak prior text)
    p4.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-left-out");
    p4.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
    const ref4 = {
      id: "prop-leftout",
      request: REQ,
      target: recordedTarget("Secret private text."),
    };
    const t4 = new Y.XmlText();
    p4.insert(0, [t4]);
    t4.insert(0, "Secret private text.", { [markKeyOf(PROPOSAL_DELETE_MARK, ref4.id)]: ref4 });
    t4.insert(t4.length, "Updated private text.", {
      [markKeyOf(PROPOSAL_INSERT_MARK, ref4.id)]: ref4,
    });

    // Rewritten paragraph containing a Document chip (must never leak walled document name)
    p5.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-with-chip");
    const ref5 = {
      id: "prop-chip",
      request: REQ,
      target: recordedTarget("See  for numbers."),
    };
    const t5a = new Y.XmlText();
    const chip = new Y.XmlElement(DOCUMENT_CHIP_NODE);
    chip.setAttribute("documentId", "doc-walled");
    chip.setAttribute("documentName", "Confidential Board Deck.pdf");
    chip.setAttribute(PROPOSAL_ATTRIBUTE, { ...ref5, kind: "delete" } as unknown as string);
    const t5b = new Y.XmlText();
    p5.insert(0, [t5a, chip, t5b]);
    t5a.insert(0, "See ", { [markKeyOf(PROPOSAL_DELETE_MARK, ref5.id)]: ref5 });
    t5b.insert(0, " for numbers.", { [markKeyOf(PROPOSAL_DELETE_MARK, ref5.id)]: ref5 });
    t5b.insert(t5b.length, "Updated summary.", {
      [markKeyOf(PROPOSAL_INSERT_MARK, ref5.id)]: ref5,
    });

    recordProposalRequest(doc, REQ, {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "p1",
      createdAt: "2026-12-06T10:00:00.000Z",
    });
  }, "seed");
  return doc;
}

describe("waitingSelectionNote", () => {
  test("explains waiting changes in one short line for Note conversations", () => {
    const doc = fixtureDoc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    expect(outOfDateProposals(blocks).size).toBe(0);

    // Ordinary selection: no extra line
    expect(waitingSelectionPromptLine(blocks, ["blk-ordinary"])).toBeNull();

    // Whole rewritten paragraph (or some new words in it)
    const rewrittenLine = waitingSelectionPromptLine(blocks, ["blk-rewritten"]);
    expect(rewrittenLine).toBe(
      `This is a suggestion the User hasn't accepted yet, and it is what they see in the note: the paragraph now reads “${NEW_REWRITE}”. Reading the note still gives the words it replaces: “${OLD_REWRITE}”. Answer about the words they see, not the replaced ones.`,
    );

    // Selection across ordinary + rewritten
    expect(waitingSelectionPromptLine(blocks, ["blk-ordinary", "blk-rewritten"])).toBe(
      `Part of the selection is a suggestion the User hasn't accepted yet, and it is what they see in the note: that text now reads “${NEW_REWRITE}”. Reading the note still gives the words it replaces: “${OLD_REWRITE}”. Answer about the words they see, not the replaced ones.`,
    );

    // Selection across rewritten + added paragraph
    expect(waitingSelectionPromptLine(blocks, ["blk-rewritten", "blk-added"])).toBe(
      `Part of the selection is suggestions the User hasn't accepted yet (including a new paragraph not in the note’s text yet), and they are what the User sees in the note: the rewritten text now reads “${NEW_REWRITE}”. Reading the note still gives the words it replaces: “${OLD_REWRITE}”. Answer about the words they see, not the replaced ones.`,
    );

    // Whole paragraph proposed new (absent from read_mind)
    expect(waitingSelectionPromptLine(blocks, ["blk-added"])).toBe(
      "These words are a new paragraph still waiting for review, so they are not in the note’s text yet.",
    );

    // Whole paragraph proposed for removal
    expect(waitingSelectionPromptLine(blocks, ["blk-removed"])).toBe(
      "These words are in a paragraph proposed for removal, still waiting for review.",
    );

    // Appears right after the quoted selection in conversationFilesPromptOf
    const named = namedNote(blocks, {
      citation: () => null,
      waiting: "(waiting)",
      busy: "(busy)",
      leftOut: "(left out)",
      leftOutChosen: "(left out)",
      leftOutMany: "(left out)",
    });
    const prompt = conversationFilesPromptOf(
      "Q4 Draft",
      "mind-1",
      "Is this right?",
      NEW_REWRITE,
      "",
      null,
      "en",
      false,
      false,
      false,
      undefined,
      null,
      { waitingSelection: rewrittenLine ?? undefined },
      {
        kind: "whole",
        version: named.version,
        json: JSON.stringify({ mindId: "mind-1", version: named.version, markdown: named.text }),
      },
    );
    expect(prompt).toContain(`The words they selected in it: “${NEW_REWRITE}”\n${rewrittenLine}`);
    expect(prompt).toContain(`¶2 (waiting) ${OLD_REWRITE}`);
  });

  test("says nothing about a left-out rewritten paragraph and never leaks Document chip names", () => {
    const doc = fixtureDoc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const sayEn = (
      key: Parameters<typeof translate>[1],
      params?: Parameters<typeof translate>[2],
    ) => translate("en", key, params);
    const sayZh = (
      key: Parameters<typeof translate>[1],
      params?: Parameters<typeof translate>[2],
    ) => translate("zh-CN", key, params);

    // Left out and rewritten alone: no old words, no claim that it is new.
    expect(waitingSelectionPromptLine(blocks, ["blk-left-out"])).toBeNull();
    expect(waitingSelectionAskLine(blocks, ["blk-left-out"], sayEn)).toBeNull();
    expect(waitingSelectionAskLine(blocks, ["blk-left-out"], sayZh)).toBeNull();

    // Left out and rewritten together with an ordinary paragraph: still says nothing.
    expect(waitingSelectionPromptLine(blocks, ["blk-ordinary", "blk-left-out"])).toBeNull();
    expect(waitingSelectionAskLine(blocks, ["blk-ordinary", "blk-left-out"], sayEn)).toBeNull();

    // Left out and rewritten together with another rewritten paragraph: describes only the shared one,
    // never leaking either the old OR the new words of the left-out paragraph.
    const withShared = waitingSelectionPromptLine(blocks, ["blk-rewritten", "blk-left-out"]);
    expect(withShared).toBe(
      `Part of the selection is a suggestion the User hasn't accepted yet, and it is what they see in the note: that text now reads “${NEW_REWRITE}”. Reading the note still gives the words it replaces: “${OLD_REWRITE}”. Answer about the words they see, not the replaced ones.`,
    );
    expect(withShared).not.toContain("Secret private text");
    expect(withShared).not.toContain("Updated private text");
    expect(withShared).not.toContain("new paragraph");
    for (const say of [sayEn, sayZh]) {
      const sharedAsk = waitingSelectionAskLine(blocks, ["blk-rewritten", "blk-left-out"], say);
      expect(sharedAsk).toContain(NEW_REWRITE);
      expect(sharedAsk).toContain(OLD_REWRITE);
      expect(sharedAsk).not.toContain("Secret private text");
      expect(sharedAsk).not.toContain("Updated private text");
    }

    // Rewritten paragraph with a Document chip: never leaks the Document name.
    const chipLine = waitingSelectionPromptLine(blocks, ["blk-with-chip"]);
    expect(chipLine).not.toContain("Confidential Board Deck");
    expect(chipLine).toContain("See for numbers.");
    expect(chipLine).toContain("Updated summary.");
  });

  test("adds the localized waiting-change line to selection handoff requests in EN and ZH", async () => {
    const doc = fixtureDoc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);

    for (const lang of ["en", "zh-CN"] as const) {
      let keptText = "";
      let selectionStart = -1;
      const ask = createAgentAsk({
        askable: () => [
          {
            id: "p1",
            name: "Claude",
            client: "claude-desktop",
            propose: true,
            askInNote: false,
            mode: "ask",
            model: null,
            models: [],
            readAll: true,
            writeAll: true,
            folders: [],
            documents: [],
            notes: [],
            walled: false,
            lastSeenAt: null,
          } as never,
        ],
        reads: () => ({ folderIds: [], documentIds: [] }),
        nameOf: () => null,
        mind: () => ({ id: "mind-1", title: "Q4 Draft", autoTitle: "" }) as never,
        meetingTranscript: () => null,
        keepRequest: (req) => {
          keptText = req.text;
          selectionStart = req.named?.selectionStart ?? -1;
          return {
            id: "req-kept",
            pairingId: req.pairingId,
            mindId: req.mindId,
            title: req.title,
            sentences: req.sentences,
            createdAt: "2026-12-06T10:10:00.000Z",
          } as never;
        },
        askedToCheck: () => {},
        whereIn: () => () => null,
        handedFile: () => null,
        mindBlocks: (_id, look) => look(blocks),
        say: (key, params) => translate(lang, key, params),
        openLink: null,
        log: { info: () => {}, warn: () => {}, error: () => {} },
      });

      await ask.ask({
        pairingId: "p1",
        mindId: "mind-1",
        ask: {
          kind: "selection",
          action: "explain",
          text: NEW_REWRITE,
          blockIds: ["blk-rewritten"],
        },
      });

      const expectedLine = waitingSelectionAskLine(blocks, ["blk-rewritten"], (key, params) =>
        translate(lang, key, params),
      );
      expect(expectedLine).toBeTruthy();
      expect(expectedLine).toContain(NEW_REWRITE);
      expect(expectedLine).toContain(OLD_REWRITE);
      expect(keptText).toContain(expectedLine ?? "");
      expect(keptText.slice(selectionStart)).toBe(NEW_REWRITE);

      const combinedLine = waitingSelectionAskLine(
        blocks,
        ["blk-rewritten", "blk-added"],
        (key, params) => translate(lang, key, params),
      );
      expect(combinedLine).toContain(NEW_REWRITE);
      expect(combinedLine).toContain(OLD_REWRITE);
    }
  });
});
