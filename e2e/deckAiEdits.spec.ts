/**
 * AI-proposed targeted edits on an open PowerPoint deck (#149 part 2), EN & ZH:
 * - Selecting a shape and asking your AI from the deck ask bar sends the deck, slide, shapeId,
 *   shapeName, and current text through `read_request`.
 * - An agent's `propose_deck_changes` waits in the deck viewer with before/after preview (nothing
 *   written before Confirm), confirms in one press writing the file itself with unchanged-slides
 *   receipt, kept original, and Undo restoring the original bytes on disk.
 * - A corrected figure the speaker notes still say is named over the deck, not once the AI has
 *   changed the notes, and again after that change's Undo (#5062).
 * - Text too long for its box shows the overflow warning with Shrink to fit / Ask AI to shorten.
 * Set INCARNAMIND_SCREENSHOTS to a folder to capture full-window EN & ZH stills at 1440 and 900.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { type MessageKey, translate } from "../src/shared/i18n";
import { part, unzip } from "../tests/helpers/docx";
import { para, pptxOf, rel, sp, txBody, xfrm } from "../tests/helpers/pptx";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  catchCopies,
  closeSettings,
  copied,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  expectRoundButton,
  launchApp,
  openDocumentAt,
  openSettings,
  pointAndClick,
  removeDataFolder,
  runCommand,
  runFromPalette,
  setLanguage,
  setWindowSize,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
const run = (text: string) => `<a:r><a:rPr lang="en-GB" sz="2000"/><a:t>${text}</a:t></a:r>`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const NOTES_NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;

const DECK = pptxOf({
  slides: [
    {
      shapes:
        sp({
          id: 2,
          name: "Title",
          spPr: xfrm(457200, 300000, 8000000, 700000),
          body: txBody(para([run("Harbour plan 2027")])),
        }) +
        sp({
          id: 3,
          name: "Summary Box",
          txBox: true,
          spPr: xfrm(457200, 1200000, 4800000, 900000),
          body: txBody(
            para([run("South quay holds 17 boats.")]),
            `<a:bodyPr wrap="square"><a:noAutofit/></a:bodyPr>`,
          ),
        }) +
        sp({
          id: 4,
          name: "Tight Note",
          txBox: true,
          spPr: xfrm(457200, 2400000, 2800000, 420000),
          body: txBody(
            para([run("Short note.")]),
            `<a:bodyPr wrap="square"><a:noAutofit/></a:bodyPr>`,
          ),
        }) +
        sp({
          id: 5,
          name: "Growing Note",
          txBox: true,
          spPr: xfrm(457200, 3200000, 2800000, 420000),
          body: txBody(
            para([run("Tide note.")]),
            `<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr>`,
          ),
        }),
      rels: rel("rNotes", "notesSlide", "../notesSlides/notesSlide1.xml"),
    },
    {
      shapes: sp({
        id: 2,
        name: "Slide Two",
        spPr: xfrm(457200, 500000, 7000000, 700000),
        body: txBody(para([run("Second slide stays untouched.")])),
      }),
    },
    {
      shapes: sp({
        id: 2,
        name: "Slide Three",
        spPr: xfrm(457200, 500000, 7000000, 700000),
        body: txBody(para([run("Third slide stays untouched.")])),
      }),
    },
  ],
  parts: [
    { name: "_rels/.rels", data: ROOT_RELS },
    {
      name: "ppt/notesSlides/notesSlide1.xml",
      data: `<p:notes ${NOTES_NS}><p:cSld><p:spTree>${sp({ id: 2, name: "Notes", ph: '<p:ph type="body" idx="1"/>', body: txBody(para([run("Say that 17 boats is a record.")])) })}</p:spTree></p:cSld></p:notes>`,
    },
  ],
});

async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Adds the deck to a folder of its own, "Coast"; its Document's id. */
async function addDeck(window: Page, path: string): Promise<string> {
  const documentId = await window.evaluate(async (deck) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Coast", description: "" });
    const added = await bridge.addDocuments([deck], { groupId: folder.id });
    return added.documents[0]?.id ?? "";
  }, path);
  await expectReadyDocuments(window, 1);
  return documentId;
}

/** Connects an AI that may suggest changes in Coast, as a person does in Settings; how it is started. */
async function connectDeckAi(window: Page, name: string): Promise<StdioServerParameters> {
  const page = await openSettings(window, "ai");
  await (await agentsToConnect(page))
    .locator('[data-client="other"]')
    .getByTestId("agent-connect")
    .click();
  const dialog = window.getByTestId("connect-agent-dialog");
  await dialog.getByTestId("connect-agent-name").fill(name);
  await dialog.getByTestId("agent-share-folders").check();
  await dialog.getByTestId("agent-folder").check();
  await dialog.getByTestId("agent-propose").check();
  await dialog.getByTestId("connect-agent-allow").click();
  await expect(page.locator(`[data-testid="agent-pairing"][data-name="${name}"]`)).toBeVisible();
  const settings = JSON.parse(await copied(window)) as {
    mcpServers: { incarnamind: StdioServerParameters };
  };
  await closeSettings(window);
  return { ...settings.mcpServers.incarnamind, stderr: "pipe" };
}

let dataDir: string;
let sources: string;
let home: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

for (const lang of ["en", "zh-CN"] as const) {
  test(`targeted AI deck proposal, overflow choice, receipt, Undo, and ask box (${lang})`, async () => {
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await catchCopies(window);
      await acceptPlainTextKeys(window);

      const deckPath = join(sources, "Harbour plan.pptx");
      await writeFile(deckPath, DECK);
      const originalHash = sha256(new Uint8Array(DECK));

      const documentId = await addDeck(window, deckPath);
      const server = await connectDeckAi(window, "Deck AI");

      if (lang === "zh-CN") await setLanguage(window, "zh-CN");

      // Open the deck in the viewer.
      await openDocumentAt(window, { documentId });
      await expect(window.getByTestId("viewer-deck-ask")).toBeVisible();

      // Test ⌘K command focuses the deck ask input.
      await runFromPalette(
        window,
        lang === "zh-CN" ? "让 AI 修改这张幻灯片" : "Ask your AI to change this slide",
      );
      const askInput = window.getByTestId("viewer-deck-ask-input");
      await expect(askInput).toBeFocused();

      // IME composition Enter must not submit early.
      await askInput.fill("测试");
      await askInput.evaluate((el) => {
        el.dispatchEvent(new CompositionEvent("compositionstart", { data: "测试", bubbles: true }));
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        el.dispatchEvent(new CompositionEvent("compositionend", { data: "测试", bubbles: true }));
      });
      await expect(window.getByTestId("viewer-deck-ask-status")).toHaveCount(0);

      // Send a deck edit request from the ask bar.
      await expectRoundButton(
        window.locator(".viewer-deck-ask-box"),
        "viewer-deck-ask-send",
        "viewer-deck-ask-input",
      );
      await askInput.fill("Change 17 to 19 boats");
      await window.getByTestId("viewer-deck-ask-send").click();
      await expect(window.getByTestId("viewer-deck-ask-status")).toBeVisible();

      const agent = new Client({ name: "test-deck-agent", version: "1.0.0" });
      await agent.connect(new StdioClientTransport(server));
      try {
        // Verify read_request received the deck edit request.
        const reqRes = await agent.callTool({ name: "read_request", arguments: {} });
        const reqText = (reqRes.structuredContent as { request: string }).request;
        expect(reqText).toContain(documentId);
        expect(reqText).toContain("Change 17 to 19 boats");

        // Agent reads the deck and proposes a single-shape text update.
        const readRes = await agent.callTool({ name: "read_deck", arguments: { documentId } });
        const deckInfo = readRes.structuredContent as { version: string; slideCount: number };
        expect(deckInfo.slideCount).toBe(3);

        const propRes = await agent.callTool({
          name: "propose_deck_changes",
          arguments: {
            documentId,
            version: deckInfo.version,
            summary: lang === "zh-CN" ? "更新南码头船只数量" : "Update south quay boat count",
            changes: [
              {
                kind: "text",
                slide: 1,
                shape: "3",
                paragraphs: ["South quay holds 19 boats."],
              },
            ],
          },
        });
        expect((propRes.structuredContent as { status: string }).status).toBe("waiting");

        // Live on-slide After preview renders right on the slide with a subtle outline + Before/After toggle.
        const card = window.getByTestId("viewer-deck-proposal-card");
        await expect(card).toBeVisible();
        await expect(window.getByTestId("viewer-slides")).toContainText(
          "South quay holds 19 boats.",
        );
        await expect(window.getByTestId("viewer-slide-proposal-outline")).toBeVisible();
        await card.getByTestId("viewer-deck-proposal-toggle").click();
        await expect(window.getByTestId("viewer-slides")).toContainText(
          "South quay holds 17 boats.",
        );
        await card.getByTestId("viewer-deck-proposal-toggle").click();
        await expect(window.getByTestId("viewer-slides")).toContainText(
          "South quay holds 19 boats.",
        );

        // Collapsible Details expands exact before/after text inside the same box.
        await card.getByTestId("viewer-deck-proposal-details").click();
        await expect(window.getByTestId("viewer-deck-proposal-before")).toContainText(
          "South quay holds 17 boats.",
        );
        await expect(window.getByTestId("viewer-deck-proposal-after")).toContainText(
          "South quay holds 19 boats.",
        );
        await card.getByTestId("viewer-deck-proposal-details").click();
        await shot(window, `deck-ai-proposal-1440-${lang}`);
        await setWindowSize(app, window, 900, 700);
        await shot(window, `deck-ai-proposal-900-${lang}`);
        await setWindowSize(app, window, 1440, 900);

        // Before Confirm, the file on disk is still byte-for-byte untouched.
        expect(sha256(new Uint8Array(await readFile(deckPath)))).toBe(originalHash);

        // Confirm -> receipt shows 2 unchanged, 1 changed, and writes the deck itself (no copy)!
        await card.getByTestId("viewer-deck-proposal-confirm").click();
        const receipt = window.getByTestId("viewer-deck-receipt");
        await expect(receipt).toBeVisible();
        await expect(receipt).toContainText(
          lang === "zh-CN" ? /2 张幻灯片原样保留；修改了 1 张/ : /2 slides kept .*1 changed/,
        );
        await shot(window, `deck-ai-receipt-1440-${lang}`);
        await setWindowSize(app, window, 900, 700);
        await shot(window, `deck-ai-receipt-900-${lang}`);
        await setWindowSize(app, window, 1440, 900);

        expect(sha256(new Uint8Array(await readFile(deckPath)))).not.toBe(originalHash);

        // Undo from the receipt restores the original bytes on disk with no spurious tab notice.
        await receipt.getByTestId("viewer-deck-receipt-undo").click();
        await expect(receipt).toBeHidden();
        await expect(window.getByText(/Closed.*Document viewer|已关闭/)).toHaveCount(0);
        expect(sha256(new Uint8Array(await readFile(deckPath)))).toBe(originalHash);

        const stillSaid = window.getByTestId("viewer-deck-left-figures");
        await expect(stillSaid).toHaveCount(0);
        const confirmed = async (change: Record<string, unknown>) => {
          const read = await agent.callTool({ name: "read_deck", arguments: { documentId } });
          const { version } = read.structuredContent as { version: string };
          await agent.callTool({
            name: "propose_deck_changes",
            arguments: { documentId, version, summary: "One change", changes: [change] },
          });
          await card.getByTestId("viewer-deck-proposal-confirm").click();
          await expect(receipt).toBeVisible();
        };
        const boats = ["South quay holds 19 boats."];
        await confirmed({ kind: "text", slide: 1, shape: "3", paragraphs: boats });
        await expect(stillSaid).toContainText("17");
        await confirmed({
          kind: "notes",
          slide: 1,
          paragraphs: ["Say that 19 boats is a record."],
        });
        await expect(stillSaid).toHaveCount(0);
        await receipt.getByTestId("viewer-deck-receipt-undo").click();
        await expect(stillSaid).toContainText("17");
        await shot(window, `deck-ai-notes-undone-1440-${lang}`);

        // Now test overflow on the tight box (shape "4") on the currently open deck.
        const currentDocId = await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await bridge.listDocuments();
          return docs.find((d) => d.name.includes("Harbour plan"))?.id ?? "";
        });
        const read2 = await agent.callTool({
          name: "read_deck",
          arguments: { documentId: currentDocId || documentId },
        });
        const info2 = read2.structuredContent as { version: string; documentId: string };
        await agent.callTool({
          name: "propose_deck_changes",
          arguments: {
            documentId: info2.documentId,
            version: info2.version,
            summary: lang === "zh-CN" ? "补充详细说明" : "Expand note",
            changes: [
              {
                kind: "text",
                slide: 1,
                shape: "4",
                paragraphs: [
                  "South quay holds nineteen boats across seasonal berths with steady freight.",
                ],
              },
            ],
          },
        });
        await expect(window.getByTestId("viewer-deck-proposal-overflow")).toBeVisible();
        await expect(window.getByTestId("viewer-deck-proposal-shrink")).toBeVisible();
        await expect(window.getByTestId("viewer-deck-proposal-keep")).toBeVisible();
        await expect(window.getByTestId("viewer-deck-proposal-shorten")).toBeVisible();
        await shot(window, `deck-ai-overflow-1440-${lang}`);
        await setWindowSize(app, window, 900, 700);
        await shot(window, `deck-ai-overflow-900-${lang}`);
        await setWindowSize(app, window, 1440, 900);

        await window.getByTestId("viewer-deck-proposal-shrink").click();
        await expect(window.getByTestId("viewer-deck-receipt")).toBeVisible();
      } finally {
        await agent.close();
      }
    } finally {
      await app.close();
    }
  });
  // protects=each answer to a suggestion that doesn't fit does its own thing to the file, and asking for shorter text says what to do next; fails_when=a button of the suggestion does nothing, or does what another one does
  test(`a suggestion that doesn’t fit can be shortened, rejected, kept or its box grown (${lang})`, async () => {
    const t = (key: MessageKey, params?: Record<string, string | number>) =>
      translate(lang, key, params);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await catchCopies(window);
      await acceptPlainTextKeys(window);
      const deckPath = join(sources, "Harbour plan.pptx");
      await writeFile(deckPath, DECK);
      const documentId = await addDeck(window, deckPath);
      const server = await connectDeckAi(window, "Deck AI");
      await connectDeckAi(window, "Second AI");
      if (lang === "zh-CN") await setLanguage(window, "zh-CN");
      const onDisk = async () => part(unzip(await readFile(deckPath)), "ppt/slides/slide1.xml");
      const before = await onDisk();

      await openDocumentAt(window, { documentId });
      const box = window.getByTestId("viewer-deck-ask");
      const input = box.getByTestId("viewer-deck-ask-input");
      const status = box.getByTestId("viewer-deck-ask-status");
      const which = box.getByRole("combobox", { name: t("viewer.deck.ask.agentLabel") });

      // The AI chosen is the one asked, about the box selected on the slide.
      await expect(which).toHaveCount(1);
      const slide = window.getByTestId("viewer-slide-editor").first();
      await pointAndClick(window, slide.locator('[data-shape-id="4"][data-edge="left"]'));
      const chip = box.getByTestId("viewer-deck-ask-selection");
      await expect(chip).toHaveText("Short note.");
      await pointAndClick(window, chip.getByRole("button"));
      await expect(chip).toHaveCount(0);
      await expect(input).toHaveAttribute(
        "placeholder",
        t("viewer.deck.ask.placeholder", { slide: 1 }),
      );
      await which.selectOption({ label: "Second AI" });
      await input.fill("Make it plainer");
      await pointAndClick(window, box.getByTestId("viewer-deck-ask-send"));
      await expect(status).toContainText(t("viewer.deck.ask.copied", { agent: "Second AI" }));
      await pointAndClick(window, box.getByTestId("viewer-deck-ask-stop"));
      await expect(status).toHaveCount(0);
      await input.fill("Make it plainer");
      await pointAndClick(window, box.getByTestId("viewer-deck-ask-send"));
      await expect(status).toBeVisible();
      await pointAndClick(window, box.getByTestId("viewer-deck-ask-stop-round"));
      await expect(status).toHaveCount(0);
      await expect(box.getByTestId("viewer-deck-ask-send")).toBeVisible();
      await which.selectOption({ label: "Deck AI" });

      const agent = new Client({ name: "test-deck-agent", version: "1.0.0" });
      await agent.connect(new StdioClientTransport(server));
      try {
        const long = "South quay holds nineteen boats across seasonal berths with steady freight.";
        const suggest = async (shape: string, words = long) => {
          const read = await agent.callTool({ name: "read_deck", arguments: { documentId } });
          const { version } = read.structuredContent as { version: string };
          await agent.callTool({
            name: "propose_deck_changes",
            arguments: {
              documentId,
              version,
              summary: "A longer note",
              changes: [{ kind: "text", slide: 1, shape, paragraphs: [words] }],
            },
          });
          await expect(card).toBeVisible();
        };
        const card = window.getByTestId("viewer-deck-proposal-card");
        const receipt = window.getByTestId("viewer-deck-receipt");
        const undone = async () => {
          await pointAndClick(window, receipt.getByTestId("viewer-deck-receipt-undo"));
          await expect(receipt).toBeHidden();
          expect(await onDisk()).toBe(before);
        };

        // Shorter text is asked of the AI, and the line beside the suggestion says to paste it.
        await suggest("4");
        await pointAndClick(window, card.getByTestId("viewer-deck-proposal-shorten"));
        await expect(status).toContainText(t("viewer.deck.ask.copied", { agent: "Deck AI" }));
        await expect(card).toBeVisible();
        await shot(window, `deck-ai-shorten-1440-${lang}`);
        const asked = await agent.callTool({ name: "read_request", arguments: {} });
        const { request } = asked.structuredContent as { request: string };
        expect(request).toContain(t("viewer.deck.ask.shortenPrompt"));
        expect(request).toContain(long);

        await pointAndClick(window, card.getByTestId("viewer-deck-proposal-reject"));
        await expect(card).toHaveCount(0);
        await expect(window.getByTestId("viewer-slides")).toContainText("Short note.");
        expect(await onDisk()).toBe(before);
        await pointAndClick(window, box.getByTestId("viewer-deck-ask-stop"));
        await expect(status).toHaveCount(0);

        // Kept as it is: the words change, the box and the letters' size don't.
        await suggest("4");
        await pointAndClick(window, card.getByTestId("viewer-deck-proposal-keep"));
        await expect(receipt).toBeVisible();
        const kept = await onDisk();
        expect(kept).toContain(long);
        expect(kept).not.toContain("fontScale");
        expect(kept).toContain('<a:ext cx="2800000" cy="420000"/>');
        await undone();

        // Grown: the same words, in a taller box.
        await suggest("5");
        await pointAndClick(window, card.getByTestId("viewer-deck-proposal-grow"));
        await expect(receipt).toBeVisible();
        const grown = await onDisk();
        expect(grown).toContain(long);
        const heights = [...grown.matchAll(/<a:ext cx="2800000" cy="(\d+)"\/>/g)].map((each) =>
          Number(each[1]),
        );
        expect(heights).toHaveLength(2);
        expect(heights[0]).toBe(420000);
        expect(heights[1]).toBeGreaterThan(420000);
        await undone();

        // ⌘K answers a suggestion too.
        const short = "Nineteen boats.";
        await suggest("4", short);
        await runCommand(window, "deck.rejectProposal", t("viewer.deck.command.rejectProposal"));
        await expect(card).toHaveCount(0);
        expect(await onDisk()).toBe(before);
        await suggest("4", short);
        await runCommand(window, "deck.confirmProposal", t("viewer.deck.command.confirmProposal"));
        await expect(receipt).toBeVisible();
        expect(await onDisk()).toContain(short);
        await undone();
      } finally {
        await agent.close();
      }
    } finally {
      await app.close();
    }
  });
}
