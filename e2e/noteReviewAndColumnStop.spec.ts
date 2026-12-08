import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import {
  type CoreBridge,
  MIND_CONTENT_FIELD,
  MIND_PROPOSAL_REQUESTS_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { targetHash } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useLocalChatModel as setLocalChatModel,
  setWindowSize,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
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
    doc.getMap(MIND_PROPOSAL_REQUESTS_FIELD).set(spec.requestId, {
      source: "edit-with-ai",
      action: "instruction",
      reason: "Clarify wording",
      createdAt: "2026-12-08T12:00:00.000Z",
    });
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

    // 9. Resolving the last remaining change clears everything; Undo brings it back.
    // Accept 5 of the remaining 6 via bar so 1 stays, then resolve the final one via keyboard.
    for (let left = 6; left > 1; left--) {
      await pointAndClick(window, footBar.getByTestId("changes-foot-accept"));
    }
    await expect(footBar).toHaveCount(0);
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(1);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(1);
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

    // 8. Resolving the last remaining card clears all cards; Undo restores it.
    while ((await cards.count()) > 1) {
      await pointAndClick(window, cards.first().getByTestId("change-accept"));
    }
    await expect(cards).toHaveCount(1);
    await expect(footBar).toHaveCount(0);
    await pointAndClick(window, cards.first().getByTestId("change-accept"));
    await expect(cards).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(cards).toHaveCount(1);

    // 9. Adjacent boundary disambiguation (including a single-character insertion):
    //    rejecting middle proposal B from [A][B][C] focuses C at A.to === C.from; pressing Cmd+Enter
    //    must accept ONLY C ("!") and leave preceding proposal A waiting.
    await pointAndClick(window, cards.first().getByTestId("change-accept"));
    await expect(cards).toHaveCount(0);
    await arriveProposal(window, mindId, {
      paragraphIndex: 0,
      proposalId: "adj-a",
      requestId: "req-adj-a",
      replacement: "AAA",
      appendOnly: true,
      noSpace: true,
    });
    await arriveProposal(window, mindId, {
      paragraphIndex: 0,
      proposalId: "adj-b",
      requestId: "req-adj-b",
      replacement: "BBB",
      appendOnly: true,
      noSpace: true,
    });
    await arriveProposal(window, mindId, {
      paragraphIndex: 0,
      proposalId: "adj-c",
      requestId: "req-adj-c",
      replacement: "!",
      appendOnly: true,
      noSpace: true,
    });
    await expect(cards).toHaveCount(3);
    await pointAndClick(window, cards.nth(1).getByTestId("change-reject"));
    await expect(cards).toHaveCount(2);
    await window.keyboard.press("ControlOrMeta+Enter");
    // Only adj-c ("!") was accepted; adj-a ("AAA") must still wait!
    await expect(cards).toHaveCount(1);
    await expect(editor.locator('[data-proposal-id="adj-a"]')).toHaveCount(1);
    await expect(editor.locator('[data-proposal-id="adj-c"]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("with three concurrent runs and the conversation column open, Stop in the column stops only the shown run and Stop in a Note foot stops only that Note (#4243)", async () => {
  test.setTimeout(180_000);
  await writeFile(join(bin, "mode"), "wait");
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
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

    // Select convC (still running in Note Gamma) in the column, then close the column so Note Alpha's foot shows.
    await pickConversation("Check Gamma");
    await expect(column.getByTestId("note-ask-working-note")).toContainText("Note Gamma");
    await pointAndClick(window, column.getByTestId("conversation-name"));
    await pointAndClick(window, window.getByTestId("note-column-close"));
    await expect(column).toHaveCount(0);

    // In Note Alpha's foot (with convC selected), Stop stops ONLY Note Alpha's run (convA); convC keeps running!
    await expect(askBox).toBeVisible();
    await expect(askBox.getByTestId("note-ask-working-note")).toContainText("Note Gamma");
    await expect(askBox.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, askBox.getByTestId("note-ask-stop"));

    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([started.convC]);
    // Now Note Alpha has no running turn -> Note Alpha's foot shows NO Stop button even though convC runs.
    await expect(askBox.getByTestId("note-ask-stop")).toHaveCount(0);
    await expect(askBox.getByTestId("note-ask-send")).toBeVisible();

    // Switch to Note Gamma and stop convC cleanly from its foot.
    await openFromAllByKey(window, `mind:${noteC}`);
    const gammaFoot = window.locator(`[data-testid="note-ask"][data-mind-id="${noteC}"]`);
    await expect(gammaFoot.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, gammaFoot.getByTestId("note-ask-stop"));
    await expect.poll(runningIds, { timeout: 20_000 }).toEqual([]);
  } finally {
    await app.close();
  }
});
