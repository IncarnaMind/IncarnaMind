import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  type CoreBridge,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { targetHash } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  focusSettled,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useLocalChatModel as setLocalChatModel,
  setWindowSize,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  let firstError: unknown;
  for (const folder of [dataDir, sources, home, bin]) {
    try {
      await removeDataFolder(folder);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
});

/**
 * Injects an arriving waiting proposal into paragraph `paragraphIndex` via real Yjs sync
 * (`bridge.applyMindUpdate`), matching how background AI changes arrive in an open Note.
 */
async function arriveProposal(
  window: Page,
  mindId: string,
  spec: {
    paragraphIndex: number;
    proposalId: string;
    requestId: string;
    replacement: string;
    /** When true, appends an additional inline insertion at the end of the paragraph instead of replacing the whole text. */
    appendOnly?: boolean;
    /** When true with appendOnly, inserts without a leading space so adjacent proposals share an exact boundary. */
    noSpace?: boolean;
    /** When true, marks the proposal request as a Word tracked change (`theirs: true`). */
    wordChange?: boolean;
    /** When true, inserts a new whole-block added paragraph at `paragraphIndex` (`PROPOSAL_ATTRIBUTE`). */
    wholeBlockAdd?: boolean;
  },
): Promise<void> {
  const bytes = await window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { state } = await bridge.openMind(id);
    return Array.from(state);
  }, mindId);

  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(bytes));
  const before = Y.encodeStateVector(doc);

  doc.transact(() => {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    if (spec.wholeBlockAdd) {
      const added = new Y.XmlElement("paragraph");
      added.setAttribute(PROPOSAL_ATTRIBUTE, {
        id: spec.proposalId,
        request: spec.requestId,
        kind: "insert",
      } as unknown as string);
      const text = new Y.XmlText();
      text.insert(0, spec.replacement);
      added.insert(0, [text]);
      blocks.insert(spec.paragraphIndex, [added]);
    } else {
      const para = blocks.get(spec.paragraphIndex);
      if (!(para instanceof Y.XmlElement)) {
        throw new Error(`Paragraph ${spec.paragraphIndex} not found`);
      }
      const textNode = para.get(0);
      if (!(textNode instanceof Y.XmlText)) {
        throw new Error(`Text node in paragraph ${spec.paragraphIndex} not found`);
      }
      const currentText = textNode.toString();
      const ref = {
        id: spec.proposalId,
        request: spec.requestId,
        ...(spec.appendOnly ? {} : { target: targetHash(currentText) }),
      };
      if (spec.appendOnly) {
        textNode.insert(
          currentText.length,
          spec.noSpace ? spec.replacement : ` ${spec.replacement}`,
          {
            [PROPOSAL_INSERT_MARK]: ref,
          },
        );
      } else {
        textNode.format(0, currentText.length, { [PROPOSAL_DELETE_MARK]: ref });
        textNode.insert(currentText.length, spec.replacement, { [PROPOSAL_INSERT_MARK]: ref });
      }
    }
    doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(
      spec.requestId,
      spec.wordChange
        ? {
            source: "word-change",
            author: "Reviewer",
            date: "2026-12-08T12:00:00.000Z",
          }
        : {
            source: "edit-with-ai",
            action: "instruction",
            reason: "Clarify wording",
            createdAt: "2026-12-08T12:00:00.000Z",
          },
    );
  });

  const diff = Array.from(Y.encodeStateAsUpdate(doc, before));
  await window.evaluate(
    async ({ id, update }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.applyMindUpdate(id, new Uint8Array(update));
    },
    { id: mindId, update: diff },
  );
}

async function applyMindDocEdit(
  window: Page,
  mindId: string,
  edit: (doc: Y.Doc) => void,
): Promise<void> {
  const bytes = await window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { state } = await bridge.openMind(id);
    return Array.from(state);
  }, mindId);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(bytes));
  const before = Y.encodeStateVector(doc);
  doc.transact(() => edit(doc));
  const diff = Array.from(Y.encodeStateAsUpdate(doc, before));
  await window.evaluate(
    async ({ id, update }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.applyMindUpdate(id, new Uint8Array(update));
    },
    { id: mindId, update: diff },
  );
}

/** Withdraws a waiting proposal from paragraph `paragraphIndex` as another window/sync would. */
async function withdrawProposal(
  window: Page,
  mindId: string,
  paragraphIndex: number,
): Promise<void> {
  await applyMindDocEdit(window, mindId, (doc) => {
    const para = doc.getXmlFragment(MIND_CONTENT_FIELD).get(paragraphIndex);
    if (!(para instanceof Y.XmlElement)) throw new Error(`Paragraph ${paragraphIndex} not found`);
    const text = para.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error(`Text in paragraph ${paragraphIndex} missing`);
    let at = 0;
    for (const run of text.toDelta() as {
      insert: string;
      attributes?: Record<string, unknown>;
    }[]) {
      const len = run.insert.length;
      if (run.attributes?.[PROPOSAL_INSERT_MARK]) {
        text.delete(at, len);
      } else {
        if (run.attributes?.[PROPOSAL_DELETE_MARK]) {
          text.format(at, len, { [PROPOSAL_DELETE_MARK]: null });
        }
        at += len;
      }
    }
  });
}

/** Replaces a waiting proposal in one Yjs update, as an AI revision would. */
async function reviseProposal(
  window: Page,
  mindId: string,
  spec: { paragraphIndex: number; proposalId: string; requestId: string; replacement: string },
): Promise<void> {
  await applyMindDocEdit(window, mindId, (doc) => {
    const para = doc.getXmlFragment(MIND_CONTENT_FIELD).get(spec.paragraphIndex);
    if (!(para instanceof Y.XmlElement)) {
      throw new Error(`Paragraph ${spec.paragraphIndex} not found`);
    }
    const text = para.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error(`Text in paragraph ${spec.paragraphIndex} missing`);
    }
    let at = 0;
    for (const run of text.toDelta() as {
      insert: string;
      attributes?: Record<string, unknown>;
    }[]) {
      const len = run.insert.length;
      if (run.attributes?.[PROPOSAL_INSERT_MARK]) {
        text.delete(at, len);
      } else {
        if (run.attributes?.[PROPOSAL_DELETE_MARK]) {
          text.format(at, len, { [PROPOSAL_DELETE_MARK]: null });
        }
        at += len;
      }
    }
    const plain = text.toString();
    const ref = { id: spec.proposalId, request: spec.requestId, target: targetHash(plain) };
    text.format(0, plain.length, { [PROPOSAL_DELETE_MARK]: ref });
    text.insert(plain.length, spec.replacement, { [PROPOSAL_INSERT_MARK]: ref });
    doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(spec.requestId, {
      source: "edit-with-ai",
      action: "instruction",
      reason: "Clarify wording",
      createdAt: "2026-12-08T12:00:00.000Z",
    });
  });
}

/** Edits words inside a paragraph's deleted run so its waiting proposal becomes out-of-date. */
async function makeProposalOutOfDate(
  window: Page,
  mindId: string,
  paragraphIndex: number,
): Promise<void> {
  await applyMindDocEdit(window, mindId, (doc) => {
    const para = doc.getXmlFragment(MIND_CONTENT_FIELD).get(paragraphIndex);
    if (!(para instanceof Y.XmlElement)) throw new Error(`Paragraph ${paragraphIndex} not found`);
    const text = para.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error(`Text in paragraph ${paragraphIndex} missing`);
    text.delete(4, 4);
  });
}

async function placeCaretAtRun(
  window: Page,
  paragraphIndex: number,
  runText: string,
  offset: number,
): Promise<void> {
  // Let ProseMirror's 20 ms focus timer settle before setting a raw DOM selection (#1741).
  const editor = window.getByTestId("mind-editor");
  await editor.focus();
  await focusSettled(window, editor);
  await window.evaluate(
    ({ para, text, at }) => {
      const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
      const p = ed.querySelectorAll(":scope > p")[para] as HTMLElement;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let node: Node | null = walker.nextNode();
      while (node) {
        if (node.textContent === text) break;
        node = walker.nextNode();
      }
      if (!node) throw new Error(`Text run "${text}" not found in paragraph ${para}`);
      const range = document.createRange();
      range.setStart(node, at);
      range.collapse(true);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    },
    { para: paragraphIndex, text: runText, at: offset },
  );
}

async function selectBetweenRuns(
  window: Page,
  start: { para: number; text: string; at: number },
  end: { para: number; text: string; at: number },
): Promise<void> {
  // Let ProseMirror's 20 ms focus timer settle before setting a raw DOM range (#1741).
  const editor = window.getByTestId("mind-editor");
  await editor.focus();
  await focusSettled(window, editor);
  await window.evaluate(
    ({ s, e }) => {
      const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
      const ps = ed.querySelectorAll(":scope > p");
      const findNode = (para: number, text: string): Node => {
        const p = ps[para] as HTMLElement;
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let node: Node | null = walker.nextNode();
        while (node) {
          if (node.textContent?.includes(text)) return node;
          node = walker.nextNode();
        }
        throw new Error(`Text run containing "${text}" not found in paragraph ${para}`);
      };
      const startNode = findNode(s.para, s.text);
      const endNode = findNode(e.para, e.text);
      const range = document.createRange();
      range.setStart(startNode, s.at);
      range.setEnd(endNode, e.at);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    },
    { s: start, e: end },
  );
}

const currentProposalTexts = (window: Page) =>
  window.evaluate(() => {
    const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
    return [...ed.querySelectorAll(".proposal-current")].map((el) => el.textContent ?? "");
  });

const currentParagraphIndices = (window: Page) =>
  window.evaluate(() => {
    const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
    const ps = [...ed.querySelectorAll(":scope > p")];
    return ps
      .map((p, i) => (p.querySelector(".proposal-current") !== null ? i : -1))
      .filter((i) => i >= 0);
  });

const caretParagraphIndex = (window: Page) =>
  window.evaluate(() => {
    const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
    const ps = [...ed.querySelectorAll(":scope > p")];
    const anchor = document.getSelection()?.anchorNode;
    return anchor ? ps.findIndex((p) => p.contains(anchor)) : -1;
  });

const PARAGRAPHS = [
  "Zero paragraph reserved for arrival before current.",
  "First paragraph about spring tides at full moon.",
  "Second paragraph about neap tides seven days later.",
  "Third paragraph about estuary swell past the breakwater.",
  "Fourth paragraph about inner channel depth at low water.",
  "Fifth paragraph reserved for arrival after current.",
  "Sixth paragraph reserved for typing while changes arrive.",
];

async function seedNoteWithFourChanges(window: Page, title: string): Promise<string> {
  const mindId = await writeNote(
    window,
    title,
    PARAGRAPHS.map((text) => ({ text })),
  );
  await openFromAllByKey(window, `mind:${mindId}`);
  const editor = window.getByTestId("mind-editor");
  await expect(editor.locator(":scope > p")).toHaveCount(PARAGRAPHS.length);
  await arriveProposal(window, mindId, {
    paragraphIndex: 1,
    proposalId: "p1",
    requestId: "req-1",
    replacement: "Revised first paragraph about spring tides.",
  });
  await arriveProposal(window, mindId, {
    paragraphIndex: 2,
    proposalId: "p2",
    requestId: "req-2",
    replacement: "Revised second paragraph about neap tides.",
  });
  await arriveProposal(window, mindId, {
    paragraphIndex: 3,
    proposalId: "p3",
    requestId: "req-3",
    replacement: "Revised third paragraph about estuary swell.",
  });
  await arriveProposal(window, mindId, {
    paragraphIndex: 4,
    proposalId: "p4",
    requestId: "req-4",
    replacement: "Revised fourth paragraph about inner channel.",
  });
  return mindId;
}

test("narrow review bar keeps current fixed on arrivals (before/at/after/typing), advances after bar/keyboard/card accept & reject, wraps at end, and returns on Undo (#4243)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await setLocalChatModel(window);
  try {
    await setLanguage(window, "en");
    // 1100px with sidebar open -> narrow mode (side cards fold into narrow foot bar).
    await setWindowSize(app, window, 1100, 860);
    const mindId = await seedNoteWithFourChanges(window, "Narrow stepper review");
    const editor = window.getByTestId("mind-editor");
    const paragraphs = editor.locator(":scope > p");
    const footBar = window.getByTestId("changes-foot-bar");
    const pos = footBar.getByTestId("changes-foot-position");

    await expect(footBar).toBeVisible();
    await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
    await expect(pos).toHaveText("1/4");

    // Step to p2 (paragraph 2, 2/4).
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(pos).toHaveText("2/4");
    await expect(paragraphs.nth(2).locator(".proposal-current")).not.toHaveCount(0);

    // 1. Arrival BEFORE current (paragraph 0): count grows, p2 stays current (3/5).
    await arriveProposal(window, mindId, {
      paragraphIndex: 0,
      proposalId: "p0",
      requestId: "req-0",
      replacement: "Revised zero paragraph.",
    });
    await expect(pos).toHaveText("3/5");
    await expect(paragraphs.nth(2).locator(".proposal-current")).not.toHaveCount(0);
    await expect(paragraphs.nth(0).locator(".proposal-current")).toHaveCount(0);

    // 2. Arrival AFTER current (paragraph 5): p2 stays current (3/6).
    await arriveProposal(window, mindId, {
      paragraphIndex: 5,
      proposalId: "p5",
      requestId: "req-5",
      replacement: "Revised fifth paragraph.",
    });
    await expect(pos).toHaveText("3/6");
    await expect(paragraphs.nth(2).locator(".proposal-current")).not.toHaveCount(0);

    const currentInProposal = (p: ReturnType<typeof paragraphs.nth>, id: string) =>
      p.locator(
        `[data-proposal-id="${id}"].proposal-current, [data-proposal-id="${id}"] .proposal-current, .proposal-current [data-proposal-id="${id}"]`,
      );

    // 3. Arrival AT current (adjacent change from another request inside paragraph 2): p2 stays current (3/7).
    await arriveProposal(window, mindId, {
      paragraphIndex: 2,
      proposalId: "p2-adj",
      requestId: "req-2-adj",
      replacement: "Extra note.",
      appendOnly: true,
    });
    await expect(pos).toHaveText("3/7");
    await expect(currentInProposal(paragraphs.nth(2), "p2")).not.toHaveCount(0);
    await expect(currentInProposal(paragraphs.nth(2), "p2-adj")).toHaveCount(0);

    // 4. Arrival WHILE TYPING in ordinary paragraph 6: p2 stays current (3/8) and typed text holds.
    await pointAndClick(window, paragraphs.nth(6));
    await window.keyboard.press("End");
    await window.keyboard.type(" DRAFT");
    await expect(pos).toHaveText("3/7");
    await arriveProposal(window, mindId, {
      paragraphIndex: 6,
      proposalId: "p6",
      requestId: "req-6",
      replacement: "Incoming sixth change.",
      appendOnly: true,
    });
    await expect(pos).toHaveText("3/8");
    await expect(currentInProposal(paragraphs.nth(2), "p2")).not.toHaveCount(0);
    await expect(paragraphs.nth(6)).toContainText("DRAFT");

    // Clean up p2-adj by clicking it and rejecting so paragraphs 0..6 map 1:1 to cards.
    await pointAndClick(window, paragraphs.nth(2).locator('[data-proposal-id="p2-adj"]').first());
    await expect(pos).toHaveText("4/8");
    await window.keyboard.press("ControlOrMeta+Backspace");
    // After rejecting p2-adj (4/8), next waiting change is p3 (paragraph 3) -> 4/7 (NOT 1/7!).
    await expect(pos).toHaveText("4/7");
    await expect(paragraphs.nth(3).locator(".proposal-current")).not.toHaveCount(0);

    // 5. Accept by keyboard (Cmd+Enter) at caret on p3 (4/7) -> advances to p4 (4/6, NOT 1/6!), then Undo returns to p3 (4/7).
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(paragraphs.nth(3).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(paragraphs.nth(3).locator("ins.proposal-insert")).not.toHaveCount(0);
    await expect(pos).toHaveText("4/7");
    await expect(paragraphs.nth(3).locator(".proposal-current")).not.toHaveCount(0);

    // 6. Reject by keyboard (Cmd+Backspace) at caret on p3 (4/7) -> advances to p4 (4/6), then Undo returns to p3 (4/7).
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(paragraphs.nth(3).locator("ins.proposal-insert")).toHaveCount(0);
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4/7");
    await expect(paragraphs.nth(3).locator(".proposal-current")).not.toHaveCount(0);

    // 7. Accept and Reject by narrow bar (changes-foot-accept / changes-foot-reject) + Undo.
    await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4/7");
    await expect(paragraphs.nth(3).locator(".proposal-current")).not.toHaveCount(0);

    await pointAndClick(window, footBar.getByTestId("changes-foot-reject"));
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4/7");
    await expect(paragraphs.nth(3).locator(".proposal-current")).not.toHaveCount(0);

    // 8. Accept and Reject by narrow anchored card (change-accept / change-reject) + Undo.
    const narrowCard = window.locator(".change-card-narrow");
    await expect(narrowCard).toBeVisible();
    await pointAndClick(window, narrowCard.getByTestId("change-accept"));
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4/7");
    await expect(narrowCard).toBeVisible();
    await pointAndClick(window, narrowCard.getByTestId("change-reject"));
    await expect(pos).toHaveText("4/6");
    await expect(paragraphs.nth(4).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4/7");

    // 8. Resolving the LAST change (7/7) wraps to 1/6 by bar, keyboard, AND card, and Undo returns to 7/7.
    await pointAndClick(window, paragraphs.nth(6).locator('[data-proposal-id="p6"]').first());
    await expect(pos).toHaveText("7/7");
    // By narrow bar Accept: wraps to 1/6.
    await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    await expect(pos).toHaveText("1/6");
    await expect(paragraphs.nth(0).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("7/7");
    // By keyboard Reject: wraps to 1/6.
    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(pos).toHaveText("1/6");
    await expect(paragraphs.nth(0).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("7/7");
    // By narrow card Accept: wraps to 1/6.
    await expect(narrowCard).toBeVisible();
    await pointAndClick(window, narrowCard.getByTestId("change-accept"));
    await expect(pos).toHaveText("1/6");
    await expect(paragraphs.nth(0).locator(".proposal-current")).not.toHaveCount(0);

    // 9. Refused accept on a LATER card (2/6, not card 1!) stays put across narrow bar and Cmd+Enter (#4243 B4).
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(pos).toHaveText("2/6");
    await makeProposalOutOfDate(window, mindId, 1);
    await expect(paragraphs.nth(1).locator(".proposal-stale")).not.toHaveCount(0);
    await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    await expect(pos).toHaveText("2/6");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(pos).toHaveText("2/6");
    await expect(paragraphs.nth(1).locator(".proposal-current")).not.toHaveCount(0);
    // Reject the out-of-date card so remaining 5 are clean.
    await pointAndClick(window, footBar.getByTestId("changes-foot-reject"));
    await expect(pos).toHaveText("2/5");

    // 10. Resolving the last remaining change clears everything; Undo brings it back.
    for (let left = 5; left > 1; left--) {
      await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    }
    await expect(footBar).toHaveCount(0);
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(0);
    await expect(editor.locator(".proposal-current")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(1);
    await expect(editor.locator(".proposal-current")).not.toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("wide margin review keeps current fixed on arrivals (before/at/after/typing), advances after keyboard/card accept & reject, wraps at end, and returns on Undo (#4243)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await setLocalChatModel(window);
  try {
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    const mindId = await seedNoteWithFourChanges(window, "Wide margin stepper review");
    // Collapse sidebar after opening the Note so wide side Change Cards render beside it.
    await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    const editor = window.getByTestId("mind-editor");
    const paragraphs = editor.locator(":scope > p");
    const cards = window.getByTestId("change-card");
    const footBar = window.getByTestId("changes-foot-bar");
    const pos = footBar.getByTestId("changes-foot-position");

    await expect(window.getByTestId("change-cards-layer")).toBeVisible();
    await expect(cards).toHaveCount(4);
    await expect(footBar).toBeVisible();
    await expect(pos).toHaveText("1 of 4");

    // Step to p2 (2 of 4) and verify card 2 is open/active.
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(pos).toHaveText("2 of 4");
    await expect(cards.nth(1).locator('[data-open="true"]')).toHaveCount(1);

    // 1. Arrival BEFORE current (paragraph 0): p2 stays current (3 of 5) and active card stays p2.
    await arriveProposal(window, mindId, {
      paragraphIndex: 0,
      proposalId: "p0",
      requestId: "req-0",
      replacement: "Revised zero paragraph.",
    });
    await expect(cards).toHaveCount(5);
    await expect(pos).toHaveText("3 of 5");
    await expect(cards.nth(2).locator('[data-open="true"]')).toHaveCount(1);

    // 2. Arrival AFTER current (paragraph 5): p2 stays current (3 of 6) and active card stays p2.
    await arriveProposal(window, mindId, {
      paragraphIndex: 5,
      proposalId: "p5",
      requestId: "req-5",
      replacement: "Revised fifth paragraph.",
    });
    await expect(cards).toHaveCount(6);
    await expect(pos).toHaveText("3 of 6");
    await expect(cards.nth(2).locator('[data-open="true"]')).toHaveCount(1);

    // 3. Arrival AT current (adjacent card in paragraph 2): p2 stays current (3 of 7).
    await arriveProposal(window, mindId, {
      paragraphIndex: 2,
      proposalId: "p2-adj",
      requestId: "req-2-adj",
      replacement: "Margin addendum.",
      appendOnly: true,
    });
    await expect(cards).toHaveCount(7);
    await expect(pos).toHaveText("3 of 7");
    await expect(cards.nth(2).locator('[data-open="true"]')).toHaveCount(1);

    // 4. Arrival WHILE TYPING in paragraph 6: p2 stays current (3 of 8).
    await pointAndClick(window, paragraphs.nth(6));
    await window.keyboard.press("End");
    await window.keyboard.type(" WIDE");
    await arriveProposal(window, mindId, {
      paragraphIndex: 6,
      proposalId: "p6",
      requestId: "req-6",
      replacement: "Incoming sixth wide change.",
      appendOnly: true,
    });
    await expect(cards).toHaveCount(8);
    await expect(pos).toHaveText("3 of 8");
    await expect(paragraphs.nth(6)).toContainText("WIDE");

    // Reject p2-adj via its margin card directly (4 of 8 -> next is p3 at 4 of 7).
    await pointAndClick(window, cards.nth(3).getByTestId("change-reject"));
    await expect(cards).toHaveCount(7);
    await expect(pos).toHaveText("4 of 7");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);

    // 5. Accept & Reject by keyboard (Cmd+Enter / Cmd+Backspace) at caret on p3 (4 of 7) -> p4 (4 of 6), Undo returns to p3 (4 of 7).
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(pos).toHaveText("4 of 6");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4 of 7");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);

    await window.keyboard.press("ControlOrMeta+Backspace");
    await expect(pos).toHaveText("4 of 6");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4 of 7");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);

    // 6. Accept & Reject by margin card (change-accept / change-reject) -> next card active, Undo returns.
    await pointAndClick(window, cards.nth(3).getByTestId("change-accept"));
    await expect(pos).toHaveText("4 of 6");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4 of 7");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);

    await pointAndClick(window, cards.nth(3).getByTestId("change-reject"));
    await expect(pos).toHaveText("4 of 6");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("4 of 7");
    await expect(cards.nth(3).locator('[data-open="true"]')).toHaveCount(1);

    // 7. Resolving the LAST card (7 of 7) by keyboard AND by margin card wraps to 1 of 6 (card 1 active); Undo returns to 7 of 7.
    await pointAndClick(window, paragraphs.nth(6).locator('[data-proposal-id="p6"]').first());
    await expect(pos).toHaveText("7 of 7");
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(pos).toHaveText("1 of 6");
    await expect(cards.nth(0).locator('[data-open="true"]')).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(pos).toHaveText("7 of 7");
    await expect(cards.nth(6).locator('[data-open="true"]')).toHaveCount(1);

    await pointAndClick(window, cards.nth(6).getByTestId("change-reject"));
    await expect(pos).toHaveText("1 of 6");
    await expect(cards.nth(0).locator('[data-open="true"]')).toHaveCount(1);

    // 8. Refused accept on a LATER card (2 of 6, not card 1!) stays put across Cmd+Enter (and card hides Accept) (#4243 B4).
    await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
    await expect(pos).toHaveText("2 of 6");
    await expect(cards.nth(1).locator('[data-open="true"]')).toHaveCount(1);
    await makeProposalOutOfDate(window, mindId, 1);
    await expect(paragraphs.nth(1).locator(".proposal-stale")).not.toHaveCount(0);
    await expect(cards.nth(1).getByTestId("change-accept")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(pos).toHaveText("2 of 6");
    await expect(cards.nth(1).locator('[data-open="true"]')).toHaveCount(1);
    await pointAndClick(window, cards.nth(1).getByTestId("change-reject"));
    await expect(pos).toHaveText("2 of 5");

    // 9. Resolving the last remaining card clears all cards and selection; Undo restores card and opens it.
    while ((await cards.count()) > 1) {
      await pointAndClick(window, cards.first().getByTestId("change-accept"));
    }
    await expect(cards).toHaveCount(1);
    await expect(footBar).toHaveCount(0);
    await pointAndClick(window, cards.first().getByTestId("change-accept"));
    await expect(cards).toHaveCount(0);
    await expect(editor.locator(".proposal-current")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(cards).toHaveCount(1);
    await expect(cards.first().locator('[data-open="true"]')).toHaveCount(1);
    await expect(editor.locator(".proposal-current")).not.toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("stale Undo flag, withdrawn or revised changes, and tab-return Undo keep current and caret steady in narrow bar and wide margin (#4243 B1 & B3)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await setLocalChatModel(window);
  try {
    await setLanguage(window, "en");
    const otherNote = await writeNote(window, "Other tab note", [{ text: "Plain note body." }]);

    for (const mode of ["narrow", "wide"] as const) {
      await setWindowSize(app, window, mode === "narrow" ? 1100 : 1440, 860);
      const mindId = await seedNoteWithFourChanges(window, `B1 B3 ${mode}`);
      if (mode === "wide") {
        // Collapse sidebar if currently open so wide side cards render beside the Note.
        if ((await window.getByTestId("change-cards-layer").count()) === 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
        await expect(window.getByTestId("change-cards-layer")).toBeVisible();
      } else if ((await window.getByTestId("change-cards-layer").count()) > 0) {
        await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
      }

      const editor = window.getByTestId("mind-editor");
      const paragraphs = editor.locator(":scope > p");
      const footBar = window.getByTestId("changes-foot-bar");
      const pos = footBar.getByTestId("changes-foot-position");
      const fmt = (n: number, total: number) =>
        mode === "narrow" ? `${n}/${total}` : `${n} of ${total}`;

      await expect(pos).toHaveText(fmt(1, 4));
      await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
      await expect(pos).toHaveText(fmt(2, 4));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([2]);

      // B1-1 (S6 / S6w): Undo of own typing in plain paragraph must NOT arm undoPopped for a later arrival.
      await pointAndClick(window, paragraphs.nth(6));
      await window.keyboard.press("End");
      await window.keyboard.type(" hello");
      await window.waitForTimeout(600);
      await window.keyboard.press("ControlOrMeta+z");
      await expect(paragraphs.nth(6)).not.toContainText("hello");
      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `b1-new-${mode}`,
        requestId: `req-b1-new-${mode}`,
        replacement: "NEW.",
        appendOnly: true,
      });
      // Bar updates 2/4 -> 3/5 (p2 stays current), caret stays in paragraph 6 (never jumps to paragraph 0!).
      await expect(pos).toHaveText(fmt(3, 5));
      await expect.poll(() => caretParagraphIndex(window)).toBe(6);
      await expect.poll(() => currentParagraphIndices(window)).toEqual([2]);

      // B1-2 (S6d): Undo of a single typed char then arrival after current also keeps current & caret put.
      await window.keyboard.type("x");
      await window.waitForTimeout(600);
      await window.keyboard.press("ControlOrMeta+z");
      await arriveProposal(window, mindId, {
        paragraphIndex: 5,
        proposalId: `b1-late-${mode}`,
        requestId: `req-b1-late-${mode}`,
        replacement: "LATE.",
        appendOnly: true,
      });
      await expect(pos).toHaveText(fmt(3, 6));
      await expect.poll(() => caretParagraphIndex(window)).toBe(6);

      // B1-3 (S6c): Legit Undo of an Accept returns to the undone card, then stepping + arrival stays put.
      await pointAndClick(window, paragraphs.nth(2).locator("ins.proposal-insert").first());
      await expect(pos).toHaveText(fmt(3, 6));
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(pos).toHaveText(fmt(3, 5));
      await window.keyboard.press("ControlOrMeta+z");
      await expect(pos).toHaveText(fmt(3, 6));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([2]);
      await pointAndClick(window, footBar.getByTestId("changes-foot-next"));
      await expect(pos).toHaveText(fmt(4, 6));
      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `b1-after-undo-${mode}`,
        requestId: `req-b1-after-undo-${mode}`,
        replacement: "AFTER-UNDO.",
        appendOnly: true,
      });
      // p3 (paragraph 3) stays current (5/7), never stolen by arrival in paragraph 0.
      await expect(pos).toHaveText(fmt(5, 7));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);

      // B3-1: Withdraw a non-current later change (paragraph 5) -> current stays on paragraph 3 (5/6), caret stays in 3.
      await withdrawProposal(window, mindId, 5);
      await expect(pos).toHaveText(fmt(5, 6));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);
      await expect.poll(() => caretParagraphIndex(window)).toBe(3);

      // B3-2: Withdraw a non-current earlier change (paragraph 0) -> current stays on paragraph 3, single highlight.
      await withdrawProposal(window, mindId, 0);
      await expect(pos).toHaveText(fmt(3, 4));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);
      await expect.poll(() => caretParagraphIndex(window)).toBe(3);

      // B3-3: AI revises a later change (paragraph 4 swapped in one update) -> current stays on paragraph 3 (3/4).
      await reviseProposal(window, mindId, {
        paragraphIndex: 4,
        proposalId: `p4-rev-${mode}`,
        requestId: `req-p4-rev-${mode}`,
        replacement: "Revised fourth paragraph v2.",
      });
      await expect(pos).toHaveText(fmt(3, 4));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);
      await expect.poll(() => caretParagraphIndex(window)).toBe(3);

      // B3-4: AI revises the CURRENT change (paragraph 3 swapped in one update) -> stays on 3/4 (paragraph 3, NOT 4/4!).
      await reviseProposal(window, mindId, {
        paragraphIndex: 3,
        proposalId: `p3-rev-${mode}`,
        requestId: `req-p3-rev-${mode}`,
        replacement: "Revised third paragraph v2.",
      });
      await expect(pos).toHaveText(fmt(3, 4));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);

      // B3-5: Withdrawing the CURRENT change (paragraph 3) moves to nearest after it (paragraph 4, 3/3) without moving caret.
      await pointAndClick(window, paragraphs.nth(6));
      await expect.poll(() => caretParagraphIndex(window)).toBe(6);
      await withdrawProposal(window, mindId, 3);
      await expect(pos).toHaveText(fmt(3, 3));
      await expect.poll(() => caretParagraphIndex(window)).toBe(6);
      await expect.poll(() => currentParagraphIndices(window)).toEqual([4]);

      // B1-4 (S11): Accept card 2, leave the Note to another Note and return, Undo returns to card 2.
      await pointAndClick(window, paragraphs.nth(2).locator("ins.proposal-insert").first());
      await expect(pos).toHaveText(fmt(2, 3));
      await window.keyboard.press("ControlOrMeta+Enter");
      if (mode === "narrow") await expect(pos).toHaveText("2/2");
      else await expect(footBar).toHaveCount(0);
      await openFromAllByKey(window, `mind:${otherNote}`);
      await expect(window.getByTestId("mind-editor")).toContainText("Plain note body.");
      await openFromAllByKey(window, `mind:${mindId}`);
      await expect(window.getByTestId("mind-editor").locator(":scope > p")).toHaveCount(
        PARAGRAPHS.length,
      );
      if (mode === "wide" && (await window.getByTestId("change-cards-layer").count()) === 0) {
        await pointAndClick(window, window.getByTestId("sidebar-toggle"));
      }
      await pointAndClick(window, paragraphs.nth(6));
      await window.keyboard.press("ControlOrMeta+z");
      await expect(pos).toHaveText(fmt(2, 3));
      await expect.poll(() => currentParagraphIndices(window)).toEqual([2]);
      if (mode === "wide") {
        await expect(
          window.getByTestId("change-card").nth(1).locator('[data-open="true"]'),
        ).toHaveCount(1);
      }
    }
  } finally {
    await app.close();
  }
});

test("adjacent boundary shortcuts resolve only the shown current change and draw only one change as current across wide margin and narrow bar (#4243 B2)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await setLocalChatModel(window);
  try {
    await setLanguage(window, "en");

    for (const mode of ["narrow", "wide"] as const) {
      await setWindowSize(app, window, mode === "narrow" ? 1100 : 1440, 860);
      const mindId = await writeNote(window, `Boundary ${mode}`, [
        { text: "Start " },
        { text: "Plain tail paragraph." },
      ]);
      await openFromAllByKey(window, `mind:${mindId}`);
      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator(":scope > p")).toHaveCount(2);

      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `adj-a-${mode}`,
        requestId: `req-adj-a-${mode}`,
        replacement: "AAA",
        appendOnly: true,
        noSpace: true,
      });
      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `adj-b-${mode}`,
        requestId: `req-adj-b-${mode}`,
        replacement: "BBB",
        appendOnly: true,
        noSpace: true,
      });
      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `adj-c-${mode}`,
        requestId: `req-adj-c-${mode}`,
        replacement: "CCC",
        appendOnly: true,
        noSpace: true,
      });

      if (mode === "wide") {
        if ((await window.getByTestId("change-cards-layer").count()) === 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
        await expect(window.getByTestId("change-card")).toHaveCount(3);
      } else {
        if ((await window.getByTestId("change-cards-layer").count()) > 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
        await expect(window.getByTestId("changes-foot-bar")).toBeVisible();
      }

      // 1. Hand-placed caret at A|B boundary: ONLY AAA is drawn current & open, Cmd+Enter resolves ONLY AAA.
      await placeCaretAtRun(window, 0, "BBB", 0);
      await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);
      if (mode === "wide") {
        await expect(
          window.getByTestId("change-card").nth(0).locator('[data-open="true"]'),
        ).toHaveCount(1);
        await expect(window.locator('[data-testid="change-card"] [data-open="true"]')).toHaveCount(
          1,
        );
      }
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(0);
      await expect(editor.locator(`[data-proposal-id="adj-b-${mode}"]`)).toHaveCount(1);
      await expect(editor.locator(`[data-proposal-id="adj-c-${mode}"]`)).toHaveCount(1);
      // Undo restores AAA.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(1);

      if (mode === "wide") {
        // Resting pointer on card C never changes what is drawn as current or resolved at A|B.
        await placeCaretAtRun(window, 0, "BBB", 0);
        await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);
        await window.getByTestId("change-card").nth(2).hover();
        await window.waitForTimeout(100);
        await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);
        await window.keyboard.press("ControlOrMeta+Enter");
        await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(0);
        await expect(editor.locator(`[data-proposal-id="adj-b-${mode}"]`)).toHaveCount(1);
        await expect(editor.locator(`[data-proposal-id="adj-c-${mode}"]`)).toHaveCount(1);
        await window.mouse.move(8, 8);
        await window.keyboard.press("ControlOrMeta+z");
        await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(1);
      }

      // 2. Hand-placed caret at B|C boundary: ONLY BBB is drawn current & open, Cmd+Backspace rejects ONLY BBB.
      await placeCaretAtRun(window, 0, "CCC", 0);
      await expect.poll(() => currentProposalTexts(window)).toEqual(["BBB"]);
      if (mode === "wide") {
        await expect(
          window.getByTestId("change-card").nth(1).locator('[data-open="true"]'),
        ).toHaveCount(1);
        await expect(window.locator('[data-testid="change-card"] [data-open="true"]')).toHaveCount(
          1,
        );
      }
      await window.keyboard.press("ControlOrMeta+Backspace");
      await expect(editor.locator(`[data-proposal-id="adj-b-${mode}"]`)).toHaveCount(0);
      await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(1);
      await expect(editor.locator(`[data-proposal-id="adj-c-${mode}"]`)).toHaveCount(1);

      // 3. After rejecting BBB, caret sits at A|C: ONLY CCC is drawn current (NEVER both AAA and CCC!),
      //    and Cmd+Enter accepts ONLY CCC, leaving AAA waiting.
      await expect.poll(() => currentProposalTexts(window)).toEqual(["CCC"]);
      if (mode === "wide") {
        await expect(
          window.getByTestId("change-card").nth(1).locator('[data-open="true"]'),
        ).toHaveCount(1);
        await expect(window.locator('[data-testid="change-card"] [data-open="true"]')).toHaveCount(
          1,
        );
      }
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator(`[data-proposal-id="adj-c-${mode}"]`)).toHaveCount(0);
      await expect(editor.locator(`[data-proposal-id="adj-a-${mode}"]`)).toHaveCount(1);
      // Undo of CCC at A|C restores CCC as the single current highlight and open margin card (not AAA).
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator(`[data-proposal-id="adj-c-${mode}"]`)).toHaveCount(1);
      await expect.poll(() => currentProposalTexts(window)).toEqual(["CCC"]);
      if (mode === "wide") {
        await expect(
          window.getByTestId("change-card").nth(1).locator('[data-open="true"]'),
        ).toHaveCount(1);
        await expect(window.locator('[data-testid="change-card"] [data-open="true"]')).toHaveCount(
          1,
        );
      }
    }

    // 4. Wide margin with ONLY 2 adjacent cards (no foot bar): hand-placed caret at A|B resolves ONLY AAA.
    await setWindowSize(app, window, 1440, 860);
    const twoWideId = await writeNote(window, "Two adjacent wide", [{ text: "Lead " }]);
    await openFromAllByKey(window, `mind:${twoWideId}`);
    if ((await window.getByTestId("change-cards-layer").count()) === 0) {
      await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    }
    await arriveProposal(window, twoWideId, {
      paragraphIndex: 0,
      proposalId: "two-a",
      requestId: "req-two-a",
      replacement: "AAA",
      appendOnly: true,
      noSpace: true,
    });
    await arriveProposal(window, twoWideId, {
      paragraphIndex: 0,
      proposalId: "two-b",
      requestId: "req-two-b",
      replacement: "BBB",
      appendOnly: true,
      noSpace: true,
    });
    await expect(window.getByTestId("change-card")).toHaveCount(2);
    await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0);
    await placeCaretAtRun(window, 0, "BBB", 0);
    await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(
      window.getByTestId("mind-editor").locator('[data-proposal-id="two-a"]'),
    ).toHaveCount(0);
    await expect(
      window.getByTestId("mind-editor").locator('[data-proposal-id="two-b"]'),
    ).toHaveCount(1);

    // 5. Narrow mode [Word][BBB][CCC]: rejecting BBB hides the narrow foot bar, yet shortcutTargetIds
    //    keeps ONLY CCC highlighted and targeted so Cmd+Enter accepts ONLY CCC and leaves Word waiting.
    await setWindowSize(app, window, 1100, 860);
    const wordAdjId = await writeNote(window, "Word adjacent narrow", [{ text: "Base " }]);
    await openFromAllByKey(window, `mind:${wordAdjId}`);
    if ((await window.getByTestId("change-cards-layer").count()) > 0) {
      await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    }
    const wordId = `${WORD_CHANGE_ID}1`;
    await arriveProposal(window, wordAdjId, {
      paragraphIndex: 0,
      proposalId: wordId,
      requestId: "req-w-1",
      replacement: "Word",
      appendOnly: true,
      noSpace: true,
      wordChange: true,
    });
    await arriveProposal(window, wordAdjId, {
      paragraphIndex: 0,
      proposalId: "ai-b",
      requestId: "req-ai-b",
      replacement: "BBB",
      appendOnly: true,
      noSpace: true,
    });
    await arriveProposal(window, wordAdjId, {
      paragraphIndex: 0,
      proposalId: "ai-c",
      requestId: "req-ai-c",
      replacement: "!",
      appendOnly: true,
      noSpace: true,
    });
    await expect(window.getByTestId("changes-foot-bar")).toBeVisible();
    await pointAndClick(
      window,
      window.getByTestId("changes-foot-bar").getByTestId("changes-foot-reject"),
    );
    await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0);
    await expect.poll(() => currentProposalTexts(window)).toEqual(["!"]);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(
      window.getByTestId("mind-editor").locator('[data-proposal-id="ai-c"]'),
    ).toHaveCount(0);
    await expect(
      window.getByTestId("mind-editor").locator(`[data-proposal-id="${wordId}"]`),
    ).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("multi-change selection highlights every change it resolves whole, and Prev from first of three touching changes wraps to last (#4263)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  try {
    await setLanguage(window, "en");

    for (const mode of ["narrow", "wide"] as const) {
      await setWindowSize(app, window, mode === "narrow" ? 1100 : 1440, 860);
      const mindId = await seedNoteWithFourChanges(window, `Span ${mode}`);
      if (mode === "wide") {
        if ((await window.getByTestId("change-cards-layer").count()) === 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
        await expect(window.getByTestId("change-cards-layer")).toBeVisible();
      } else if ((await window.getByTestId("change-cards-layer").count()) > 0) {
        await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
      }

      const editor = window.getByTestId("mind-editor");
      const footBar = window.getByTestId("changes-foot-bar");

      // Case 1: select from inside change 1 to inside change 3 -> all three changes (del + ins) are
      // drawn `.proposal-current` whole while change 4 is not, and Cmd+Enter resolves all three.
      await selectBetweenRuns(
        window,
        { para: 1, text: "Revised first", at: 8 },
        { para: 3, text: "Revised third", at: 7 },
      );
      await expect.poll(() => currentParagraphIndices(window)).toEqual([1, 2, 3]);
      await expect
        .poll(() => currentProposalTexts(window))
        .toEqual([
          PARAGRAPHS[1],
          "Revised first paragraph about spring tides.",
          PARAGRAPHS[2],
          "Revised second paragraph about neap tides.",
          PARAGRAPHS[3],
          "Revised third paragraph about estuary swell.",
        ]);

      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator('[data-proposal-id="p1"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p2"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p3"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p4"]')).not.toHaveCount(0);

      // Undo restores all three; selecting across 1..3 again and rejecting (via foot bar in narrow,
      // Cmd+Backspace in wide) resolves all three while leaving change 4 waiting.
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor.locator('[data-proposal-id="p1"]')).not.toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p2"]')).not.toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p3"]')).not.toHaveCount(0);
      await selectBetweenRuns(
        window,
        { para: 1, text: "Revised first", at: 8 },
        { para: 3, text: "Revised third", at: 7 },
      );
      await expect.poll(() => currentParagraphIndices(window)).toEqual([1, 2, 3]);
      if (mode === "narrow") {
        await pointAndClick(window, footBar.getByTestId("changes-foot-reject"));
      } else {
        await window.keyboard.press("ControlOrMeta+Backspace");
      }
      await expect(editor.locator('[data-proposal-id="p1"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p2"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p3"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p4"]')).not.toHaveCount(0);

      // Case 2: three adjacent touching changes A, B, C -> Prev from A wraps to C ("3/3" / "3 of 3"),
      // draws ONLY C as current, and Cmd+Enter resolves ONLY C.
      const touchId = await writeNote(window, `Touch ${mode}`, [{ text: "Start " }]);
      await openFromAllByKey(window, `mind:${touchId}`);
      await expect(editor.locator(":scope > p")).toHaveCount(1);
      await arriveProposal(window, touchId, {
        paragraphIndex: 0,
        proposalId: `touch-a-${mode}`,
        requestId: `req-touch-a-${mode}`,
        replacement: "AAA",
        appendOnly: true,
        noSpace: true,
      });
      await arriveProposal(window, touchId, {
        paragraphIndex: 0,
        proposalId: `touch-b-${mode}`,
        requestId: `req-touch-b-${mode}`,
        replacement: "BBB",
        appendOnly: true,
        noSpace: true,
      });
      await arriveProposal(window, touchId, {
        paragraphIndex: 0,
        proposalId: `touch-c-${mode}`,
        requestId: `req-touch-c-${mode}`,
        replacement: "CCC",
        appendOnly: true,
        noSpace: true,
      });
      const pos = footBar.getByTestId("changes-foot-position");
      const fmt = (n: number, total: number) =>
        mode === "narrow" ? `${n}/${total}` : `${n} of ${total}`;
      await placeCaretAtRun(window, 0, "AAA", 1);
      await expect(pos).toHaveText(fmt(1, 3));
      await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);

      await pointAndClick(window, footBar.getByTestId("changes-foot-prev"));
      await expect(pos).toHaveText(fmt(3, 3));
      await expect.poll(() => currentProposalTexts(window)).toEqual(["CCC"]);

      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator(`[data-proposal-id="touch-c-${mode}"]`)).toHaveCount(0);
      await expect(editor.locator(`[data-proposal-id="touch-a-${mode}"]`)).toHaveCount(1);
      await expect(editor.locator(`[data-proposal-id="touch-b-${mode}"]`)).toHaveCount(1);
      expect(mindId).toBeTruthy();
    }
  } finally {
    await app.close();
  }
});

test("a same-request change arriving next to the card under review stays a separate card while the reviewed card keeps its extent (#4263)", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  try {
    await setLanguage(window, "en");

    for (const mode of ["wide", "narrow"] as const) {
      await setWindowSize(app, window, mode === "narrow" ? 1100 : 1440, 860);
      const mindId = await writeNote(window, `Card extent ${mode}`, [
        { text: "Start " },
        { text: "First paragraph under review." },
        { text: "Second adjacent paragraph." },
      ]);
      await openFromAllByKey(window, `mind:${mindId}`);
      const editor = window.getByTestId("mind-editor");
      await expect(editor.locator(":scope > p")).toHaveCount(3);
      if (mode === "wide") {
        if ((await window.getByTestId("change-cards-layer").count()) === 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
      } else if ((await window.getByTestId("change-cards-layer").count()) > 0) {
        await pointAndClick(window, window.getByTestId("sidebar-toggle"));
      }

      // Inline same-paragraph arrival from the SAME request while p1 is under review.
      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `same-a-${mode}`,
        requestId: `req-same-inline-${mode}`,
        replacement: "AAA",
        appendOnly: true,
        noSpace: true,
      });
      await placeCaretAtRun(window, 0, "AAA", 1);
      await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);
      if (mode === "wide") {
        await expect(window.getByTestId("change-card")).toHaveCount(1);
      }

      await arriveProposal(window, mindId, {
        paragraphIndex: 0,
        proposalId: `same-b-${mode}`,
        requestId: `req-same-inline-${mode}`,
        replacement: "BBB",
        appendOnly: true,
        noSpace: true,
      });
      if (mode === "wide") {
        await expect(window.getByTestId("change-card")).toHaveCount(2);
      } else {
        await expect(
          window.getByTestId("changes-foot-bar").getByTestId("changes-foot-position"),
        ).toHaveText("1/2");
      }
      await expect.poll(() => currentProposalTexts(window)).toEqual(["AAA"]);

      // Accepting resolves ONLY the reviewed card (same-a); same-b stays waiting as its own card.
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator(`[data-proposal-id="same-a-${mode}"]`)).toHaveCount(0);
      await expect(editor.locator(`[data-proposal-id="same-b-${mode}"]`)).toHaveCount(1);

      // Adjacent whole-block arrival from the SAME request while block 1 is under review.
      await arriveProposal(window, mindId, {
        paragraphIndex: 1,
        proposalId: `blk-a-${mode}`,
        requestId: `req-same-block-${mode}`,
        replacement: "Added first block.",
        wholeBlockAdd: true,
      });
      await placeCaretAtRun(window, 1, "Added first block.", 3);
      await expect.poll(() => currentProposalTexts(window)).toEqual(["Added first block."]);

      await arriveProposal(window, mindId, {
        paragraphIndex: 2,
        proposalId: `blk-b-${mode}`,
        requestId: `req-same-block-${mode}`,
        replacement: "Added second block.",
        wholeBlockAdd: true,
      });
      if (mode === "wide") {
        // same-b in paragraph 0 + blk-a in paragraph 1 + blk-b in paragraph 2 = 3 separate cards.
        await expect(window.getByTestId("change-card")).toHaveCount(3);
      } else {
        await expect(
          window.getByTestId("changes-foot-bar").getByTestId("changes-foot-position"),
        ).toHaveText("2/3");
      }
      await expect.poll(() => currentProposalTexts(window)).toEqual(["Added first block."]);

      if (mode === "wide") {
        await pointAndClick(
          window,
          window.getByTestId("change-card").nth(1).getByTestId("change-reject"),
        );
      } else {
        await pointAndClick(
          window,
          window.getByTestId("changes-foot-bar").getByTestId("changes-foot-reject"),
        );
      }
      await expect(editor).not.toContainText("Added first block.");
      await expect(editor).toContainText("Added second block.");
    }
  } finally {
    await app.close();
  }
});

test("with three concurrent runs and the conversation column open, Stop in the column stops only the shown run and Stop in a Note foot stops only that Note (#4243)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(bin, "mode"), "wait");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await dismissChatSetup(window);
  await acceptPlainTextKeys(window);
  try {
    await setWindowSize(app, window, 1440, 900);
    const report = join(sources, "Port report.md");
    await writeFile(report, "# Port report\n\nVessels call at Berths 1 to 4.\n");

    const { folderId, pairingId } = await window.evaluate(
      async ({ path }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
        await bridge.addDocuments([path], { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        const { pairing } = await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        return { folderId: folder.id, pairingId: pairing.id };
      },
      { path: report },
    );
    await expectReadyDocuments(window, 1);

    const noteA = await writeNote(window, "Note Alpha", [{ text: "Alpha berth log." }], {
      folderId,
    });
    const noteB = await writeNote(window, "Note Beta", [{ text: "Beta tide brief." }], {
      folderId,
    });
    const noteC = await writeNote(window, "Note Gamma", [{ text: "Gamma quay schedule." }], {
      folderId,
    });

    // Open Note A and start three concurrent background runs in three distinct conversations.
    await openFromAllByKey(window, `mind:${noteA}`);
    const askBox = window.getByTestId("note-ask");
    await expect(askBox).toBeVisible({ timeout: 20_000 });

    const started = await window.evaluate(
      async ({ a, b, c, pairing }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const runA = await bridge.askInNote({
          mindId: a,
          pairingId: pairing,
          conversationId: null,
          words: "Check Alpha",
        });
        const runB = await bridge.askInNote({
          mindId: b,
          pairingId: pairing,
          conversationId: null,
          words: "Check Beta",
        });
        const runC = await bridge.askInNote({
          mindId: c,
          pairingId: pairing,
          conversationId: null,
          words: "Check Gamma",
        });
        return {
          convA: runA.kind === "started" ? runA.conversationId : "",
          convB: runB.kind === "started" ? runB.conversationId : "",
          convC: runC.kind === "started" ? runC.conversationId : "",
        };
      },
      { a: noteA, b: noteB, c: noteC, pairing: pairingId },
    );
    expect(started.convA).not.toBe("");
    expect(started.convB).not.toBe("");
    expect(started.convC).not.toBe("");

    const runningIds = () =>
      window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const turns = await bridge.noteRunningTurns();
        return turns.map((each) => each.conversationId).sort();
      });

    await expect
      .poll(runningIds, { timeout: 20_000 })
      .toEqual([started.convA, started.convB, started.convC].sort());

    // Open the left conversation column (if it opens upward first, move it left into the column).
    await pointAndClick(window, askBox.getByTestId("note-ask-handle-toggle"));
    const column = window.getByTestId("note-column");
    if ((await column.count()) === 0) {
      await pointAndClick(window, window.getByTestId("conversation-name"));
      await pointAndClick(window, window.getByTestId("conversation-move-left"));
    }
    await expect(column).toBeVisible();

    const pickConversation = async (label: string) => {
      await pointAndClick(window, column.getByTestId("conversation-history-button"));
      const popover = window.getByTestId("note-history-popover");
      await expect(popover).toBeVisible();
      await pointAndClick(
        window,
        popover.locator('[data-testid="note-history-row-pick"]', { hasText: label }),
      );
    };

    // Select Note Beta's conversation while Note Alpha is in front.
    await pickConversation("Check Beta");

    // Column shows "Working in Note Beta" chip and its Stop stops ONLY convB (convA & convC keep running).
    await expect(column.getByTestId("note-ask-working-note")).toContainText("Note Beta");
    await expect(column.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, column.getByTestId("note-ask-stop"));

    await expect
      .poll(runningIds, { timeout: 20_000 })
      .toEqual([started.convA, started.convC].sort());
    // Still showing convB (now stopped), column shows NO Stop button (never stops unshown convA/convC).
    await expect(column.getByTestId("note-ask-stop")).toHaveCount(0);
    await expect(column.getByTestId("note-ask-send")).toBeVisible();

    // Select convC (still running in Note Gamma) in the open column, then narrow to 900 px so the
    // open conversation falls back upward (slot === null) while still showing Note Gamma's run (#4243 B4).
    await pickConversation("Check Gamma");
    await expect(column.getByTestId("note-ask-working-note")).toContainText("Note Gamma");
    await setWindowSize(app, window, 900, 860);
    await expect(column).toHaveCount(0);
    await expect(askBox).toBeVisible();
    await expect(askBox.getByTestId("note-ask-working-note")).toContainText("Note Gamma");
    await expect(askBox.getByTestId("note-ask-stop")).toBeVisible();
    // Pressing Stop in the 900 px narrow open fallback stops ONLY Note Gamma's shown run (convA keeps running!).
    await pointAndClick(window, askBox.getByTestId("note-ask-stop"));
    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([started.convA]);
    await expect(askBox.getByTestId("note-ask-stop")).toHaveCount(0);
    await expect(askBox.getByTestId("note-ask-send")).toBeVisible();

    // Start a fresh run in Note Beta, restore 1440 px, select it in the open column, then close the column
    // so Note Alpha's folded foot shows.
    const convD = await window.evaluate(
      async ({ b, pairing }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const runD = await bridge.askInNote({
          mindId: b,
          pairingId: pairing,
          conversationId: null,
          words: "Check Beta second run",
        });
        return runD.kind === "started" ? runD.conversationId : "";
      },
      { b: noteB, pairing: pairingId },
    );
    expect(convD).not.toBe("");
    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([started.convA, convD].sort());

    await setWindowSize(app, window, 1440, 900);
    await expect(column).toBeVisible();
    await pickConversation("Check Beta second run");
    await expect(column.getByTestId("note-ask-working-note")).toContainText("Note Beta");
    await pointAndClick(window, column.getByTestId("conversation-name"));
    await pointAndClick(window, window.getByTestId("note-column-close"));
    await expect(column).toHaveCount(0);

    // In Note Alpha's folded foot (with convA running in Note Alpha and convD selected in Note Beta):
    // Stop and the chip beside it belong to Note Alpha; Note Beta's run is named apart with its own
    // way to open Note Beta, in EN and ZH (#4260).
    await expect(askBox).toBeVisible();
    await expect(window.getByTestId("conversation-menu")).toBeHidden();
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await expect(askBox.getByTestId("note-ask-working-note")).toHaveCount(0);
      await expect(askBox.getByTestId("note-ask-note-chip")).toContainText("Note Alpha");
      await expect(askBox.getByTestId("note-ask-stop")).toBeVisible();
      const apart = askBox.getByTestId("note-ask-other-note-running");
      await expect(apart).toBeVisible();
      await expect(apart).toContainText("Note Beta");
      await expect(apart.getByTestId("note-ask-other-note-running-open")).toHaveText(
        lang === "en" ? "Open “Note Beta”" : "打开“Note Beta”",
      );
      if (process.env.INCARNAMIND_4260_SHOT_DIR) {
        await window.screenshot({
          path: join(process.env.INCARNAMIND_4260_SHOT_DIR, `after-folded-foot-${lang}.png`),
        });
      }
    }
    await setLanguage(window, "en");
    // Pressing Note Beta's own open control switches to Note Beta.
    await pointAndClick(window, askBox.getByTestId("note-ask-other-note-running-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteB, { timeout: 15_000 });
    await openFromAllByKey(window, `mind:${noteA}`);
    await pointAndClick(window, askBox.getByTestId("note-ask-other-note-running-name"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteB, { timeout: 15_000 });
    await openFromAllByKey(window, `mind:${noteA}`);
    await expect(askBox.getByTestId("note-ask-note-chip")).toContainText("Note Alpha");
    await expect(askBox.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, askBox.getByTestId("note-ask-stop"));

    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([convD]);
    // Now Note Alpha has no running turn -> Note Alpha's foot shows NO Stop button even though convD runs.
    await expect(askBox.getByTestId("note-ask-stop")).toHaveCount(0);
    await expect(askBox.getByTestId("note-ask-send")).toBeVisible();
    await expect(askBox.getByTestId("note-ask-other-note-running")).toHaveCount(0);

    // Re-open the column (still showing convD in Note Beta while Note Alpha is in front) and press Escape
    // inside the column composer: Escape stops the shown conversation (convD), never mind-a (#4243 B4).
    await pointAndClick(window, askBox.getByTestId("note-ask-handle-toggle"));
    await expect(column).toBeVisible();
    await expect(column.getByTestId("note-ask-working-note")).toContainText("Note Beta");
    const colInput = column.getByTestId("note-ask-input");
    await pointAndClick(window, colInput);
    await window.keyboard.press("Escape");
    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([]);
  } finally {
    await app.close();
  }
});

test("selecting across restored changes right as Undo returns them keeps all three highlighted (#4263)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  try {
    await setLanguage(window, "en");
    const editor = window.getByTestId("mind-editor");

    for (const mode of ["narrow", "wide"] as const) {
      await setWindowSize(app, window, mode === "narrow" ? 1100 : 1440, 860);
      await seedNoteWithFourChanges(window, `Undo race ${mode}`);
      if (mode === "wide") {
        if ((await window.getByTestId("change-cards-layer").count()) === 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        }
        await expect(window.getByTestId("change-cards-layer")).toBeVisible();
      } else if ((await window.getByTestId("change-cards-layer").count()) > 0) {
        await pointAndClick(window, window.getByTestId("sidebar-toggle"));
        await expect(window.getByTestId("change-cards-layer")).toHaveCount(0);
      }

      await selectBetweenRuns(
        window,
        { para: 1, text: "Revised first", at: 8 },
        { para: 3, text: "Revised third", at: 7 },
      );
      await expect.poll(() => currentParagraphIndices(window)).toEqual([1, 2, 3]);
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator('[data-proposal-id="p1"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p4"]')).not.toHaveCount(0);

      // Select across p1..p3 synchronously as soon as Undo restores them into the DOM, before
      // selectionchange or React's stepper effects run: reproduces CI run 48471005316.
      await window.evaluate(() => {
        const w = window as unknown as { __undoRaceSelected?: boolean };
        w.__undoRaceSelected = false;
        const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
        const observer = new MutationObserver(() => {
          if (!ed.querySelector('[data-proposal-id="p1"]')) return;
          if (!ed.querySelector('[data-proposal-id="p3"]')) return;
          observer.disconnect();
          const ps = ed.querySelectorAll(":scope > p");
          const findNode = (para: number, text: string): Node | null => {
            const walker = document.createTreeWalker(ps[para] as HTMLElement, NodeFilter.SHOW_TEXT);
            let node: Node | null = walker.nextNode();
            while (node) {
              if (node.textContent?.includes(text)) return node;
              node = walker.nextNode();
            }
            return null;
          };
          const startNode = findNode(1, "Revised first");
          const endNode = findNode(3, "Revised third");
          if (!startNode || !endNode) return;
          const range = document.createRange();
          range.setStart(startNode, 8);
          range.setEnd(endNode, 7);
          const sel = document.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          w.__undoRaceSelected = true;
        });
        observer.observe(ed, { childList: true, subtree: true });
      });

      await window.keyboard.press("ControlOrMeta+z");
      await expect
        .poll(() =>
          window.evaluate(
            () => (window as unknown as { __undoRaceSelected?: boolean }).__undoRaceSelected,
          ),
        )
        .toBe(true);
      await expect.poll(() => currentParagraphIndices(window)).toEqual([1, 2, 3]);
      const collapsed = await window.evaluate(() => document.getSelection()?.isCollapsed ?? true);
      expect(collapsed).toBe(false);

      // Reverse fault: accept p1..p3 again, then place a collapsed caret inside p3 synchronously
      // when Undo restores p1..p3 -> caret stays in p3 (never yanked back to p1) and p3 is current.
      await window.keyboard.press("ControlOrMeta+Enter");
      await expect(editor.locator('[data-proposal-id="p1"]')).toHaveCount(0);
      await expect(editor.locator('[data-proposal-id="p4"]')).not.toHaveCount(0);
      await window.evaluate(() => {
        const w = window as unknown as { __undoCaretPlaced?: boolean };
        w.__undoCaretPlaced = false;
        const ed = document.querySelector('[data-testid="mind-editor"]') as HTMLElement;
        const observer = new MutationObserver(() => {
          if (!ed.querySelector('[data-proposal-id="p1"]')) return;
          if (!ed.querySelector('[data-proposal-id="p3"]')) return;
          observer.disconnect();
          const p3 = ed.querySelectorAll(":scope > p")[3] as HTMLElement;
          const walker = document.createTreeWalker(p3, NodeFilter.SHOW_TEXT);
          let node: Node | null = walker.nextNode();
          while (node) {
            if (node.textContent?.includes("Revised third")) break;
            node = walker.nextNode();
          }
          if (!node) return;
          const range = document.createRange();
          range.setStart(node, 7);
          range.collapse(true);
          const sel = document.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          w.__undoCaretPlaced = true;
        });
        observer.observe(ed, { childList: true, subtree: true });
      });

      await window.keyboard.press("ControlOrMeta+z");
      await expect
        .poll(() =>
          window.evaluate(
            () => (window as unknown as { __undoCaretPlaced?: boolean }).__undoCaretPlaced,
          ),
        )
        .toBe(true);
      await expect.poll(() => currentParagraphIndices(window)).toEqual([3]);
      const caretAnchor = await window.evaluate(() => ({
        collapsed: document.getSelection()?.isCollapsed ?? false,
        text: document.getSelection()?.anchorNode?.textContent ?? "",
        offset: document.getSelection()?.anchorOffset ?? -1,
      }));
      expect(caretAnchor.collapsed).toBe(true);
      expect(caretAnchor.text).toContain("Revised third");
      expect(caretAnchor.offset).toBe(7);
    }
  } finally {
    await app.close();
  }
});
