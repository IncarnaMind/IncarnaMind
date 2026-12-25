import { mkdir, readFile, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { formatDateTime, formatTime } from "../src/shared/dates";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { pptxOf, sp, txBody, xfrm } from "../tests/helpers/pptx";
import {
  acceptPlainTextKeys,
  addDocuments,
  capture,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  newMind,
  openDocumentAt,
  openViewerVersions,
  pointAndClick,
  removeDataFolder,
  runFromPalette,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * One version list for every kind of item (#4171):
 * - Note: tab header chip, autosave folding, inline naming, read-only old version with top bar,
 *   word-by-word comparison, Put back + ⌘Z undo, and ⌘K keyboard reachability.
 * - Deck edited by hand: tab header chip, read-only earlier slides, Put back + ⌘Z undo.
 * - PDF changed on disk: dated read-only chip, kept-text footer, read-only text view, no Put back.
 * Set INCARNAMIND_SCREENSHOTS to a folder to capture full-window EN/zh-CN light/dark stills.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
  await window.evaluate(() => {
    for (const animation of document.getAnimations()) animation.finish();
  });
}

async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
const BLUE = `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="2A5BD7"/></a:solidFill>`;

const SAMPLE_DECK = pptxOf({
  slides: [
    {
      shapes:
        sp({
          id: 2,
          name: "Title",
          spPr: xfrm(457200, 300000, 8000000, 700000),
          body: txBody(
            '<a:p><a:r><a:rPr lang="en-GB" sz="2800" b="1"/><a:t>Q3 Board Review</a:t></a:r></a:p>',
          ),
        }) +
        sp({
          id: 3,
          name: "Summary",
          txBox: true,
          spPr: xfrm(457200, 1300000, 5200000, 900000),
          body: txBody(
            '<a:p><a:r><a:rPr lang="en-GB" sz="2000"/><a:t>Q3 revenue reached 410 million with 24% margin.</a:t></a:r></a:p>',
          ),
        }) +
        sp({ id: 4, name: "Box", spPr: xfrm(6400000, 1300000, 1800000, 1200000) + BLUE }),
    },
  ],
  parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
});

let dataDir: string;
let home: string;
let sources: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, home, sources]) await removeDataFolder(dir);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`Note, deck, and PDF share one version list (${language})`, async () => {
    test.setTimeout(120_000);
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setTheme(window, "light");

      // 1. Note: create versions (two consecutive autosaves + an export checkpoint + latest edit).
      await newMind(window);
      const editor = window.getByTestId("mind-editor").first();
      await expect(editor).toBeVisible();
      await editor.click();
      await window.keyboard.type("Q3 Credit Memo");
      await window.keyboard.press("Enter");
      await window.keyboard.type("Revenue stood at 410 million in Q3.");

      const mindId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const minds = await bridge.listMinds();
        const id = minds[0]?.id ?? "";
        await bridge.saveCheckpoint(id, "idle");
        return id;
      });
      expect(mindId).not.toBe("");

      await editor.click();
      await window.keyboard.press("Enter");
      await window.keyboard.type("Operating margin improved to 24 percent.");
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.saveCheckpoint(id, "idle");
      }, mindId);

      await editor.click();
      await window.keyboard.press("Enter");
      await window.keyboard.type("Exported draft for the credit committee.");
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.saveCheckpoint(id, "export");
      }, mindId);

      await editor.click();
      await window.keyboard.press("Enter");
      await window.keyboard.type("Updated revenue figure to 440 million after audit.");
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.saveCheckpoint(id, "idle");
      }, mindId);

      // Open the Note's version list via ⌘K (keyboard reachability) and verify autosave folding.
      await runFromPalette(window, t("versions.command"));
      const popover = window.getByTestId("version-list-popover");
      await expect(popover).toBeVisible();
      await expect(popover.getByTestId("version-fold-toggle")).toBeVisible();
      await shot(window, `note-list-${language}-light`);
      if (SCREENSHOTS) {
        await setTheme(window, "dark");
        await shot(window, `note-list-${language}-dark`);
        await setTheme(window, "light");
      }

      // Expand folded autosaves, then open the export version read-only.
      await pointAndClick(window, popover.getByTestId("version-fold-toggle"));
      await expect(popover.getByTestId("version-folded-list")).toBeVisible();
      const exportRow = popover
        .getByTestId("version-row")
        .filter({ hasText: t("versions.actor.export.word") })
        .first();
      const exportId = await exportRow.getAttribute("data-version-id");
      const nameNow = () =>
        window.evaluate(
          async ([id, version]) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const { versions } = await bridge.listVersions({ kind: "mind", id });
            return versions.find((each) => each.id === version)?.name ?? null;
          },
          [mindId, exportId ?? ""] as const,
        );
      // Its pencil names the version, in the list.
      await exportRow.hover();
      await pointAndClick(window, exportRow.getByTestId("version-rename-btn"));
      await expect(popover.getByTestId("version-rename-input")).toBeFocused();
      await window.keyboard.type("Committee draft 委员会稿");
      await window.keyboard.press("Enter");
      const named = popover
        .getByTestId("version-row")
        .filter({ hasText: "Committee draft 委员会稿" });
      await expect(named).toHaveCount(1);
      await expect.poll(nameNow).toBe("Committee draft 委员会稿");
      await pointAndClick(window, named.locator("button.version-row"));
      await expect(popover).toBeHidden();

      // Top line shows the older version read-only; toggle inline word-by-word comparison.
      const topBar = window.getByTestId("version-top-bar");
      await expect(topBar).toBeVisible();
      await expect(window.getByTestId("version-note-readonly")).toBeVisible();
      await shot(window, `old-version-${language}-light`);
      if (SCREENSHOTS) {
        await setTheme(window, "dark");
        await shot(window, `old-version-${language}-dark`);
        await setTheme(window, "light");
      }

      // In a group at its least width, which holds the sidebar's button before its tabs, the line
      // keeps each of its own buttons inside it (#5175).
      const groups = window.getByTestId("tab-group");
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(2);
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const room = document.querySelector('[data-testid="tab-groups"]')?.clientWidth ?? 0;
        await core.changeLayout("main", { type: "resize", widths: [306, room - 307] });
      });
      await expect
        .poll(async () => Math.round((await groups.first().boundingBox())?.width ?? 0))
        .toBeLessThanOrEqual(306 + 110);
      for (const button of ["compare", "put-back", "back"]) {
        const box = await topBar.getByTestId(`version-bar-${button}`).boundingBox();
        const group = await groups.first().boundingBox();
        if (!box || !group) throw new Error("Not drawn.");
        expect(box.x + box.width, button).toBeLessThanOrEqual(group.x + group.width);
      }
      const title = await topBar.getByTestId("version-bar-title").boundingBox();
      expect(title?.width ?? 0, "the version's name").toBeGreaterThan(60);
      await topBar.getByTestId("version-bar-rename").click({ trial: true });
      await shot(window, `old-version-narrow-${language}`);
      await window.keyboard.press("ControlOrMeta+w");
      await expect(groups).toHaveCount(1);

      // The pencil in the top line renames it there; the ⋯ menu puts it back, and Undo returns.
      await expect(topBar.getByTestId("version-bar-title")).toContainText("Committee draft");
      await pointAndClick(window, topBar.getByTestId("version-bar-rename"));
      await expect(topBar.getByTestId("version-bar-rename-input")).toBeFocused();
      await window.keyboard.press("ControlOrMeta+a");
      await window.keyboard.type("Sent to the committee");
      await window.keyboard.press("Enter");
      await expect(topBar.getByTestId("version-bar-title")).toContainText("Sent to the committee");
      await expect.poll(nameNow).toBe("Sent to the committee");
      await pointAndClick(window, window.getByTestId("page-menu"));
      await capture(window, `old-version-menu-${language}`);
      await pointAndClick(
        window,
        window.getByTestId("page-actions").getByTestId("page-version-put-back"),
      );
      await expect(topBar).toBeHidden();
      await expect(editor).not.toContainText("440 million");
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(editor).toContainText("440 million");
      await runFromPalette(window, t("versions.command"));
      const again = popover.getByTestId("version-row").filter({ hasText: "Sent to the committee" });
      await pointAndClick(window, again.locator("button.version-row"));
      await expect(topBar).toBeVisible();

      await pointAndClick(window, topBar.getByTestId("version-bar-compare"));
      await expect(window.getByTestId("version-compare-body")).toBeVisible();
      await expect(window.getByTestId("version-compare-body")).toContainText("440 million");

      // Put back the older version, verify content returned, and undo with ⌘Z.
      await pointAndClick(window, topBar.getByTestId("version-bar-put-back"));
      await expect(topBar).toBeHidden();
      await expect(editor).not.toContainText("440 million");
      await expect(window.getByTestId("undo-message")).toBeVisible();
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(editor).toContainText("440 million");

      // 2. Deck edited by hand: open version chip, inspect list, put back Version 1, undo.
      const deckPath = join(sources, "Board deck.pptx");
      await writeFile(deckPath, SAMPLE_DECK);
      await addDocuments(window, [deckPath]);
      const deckId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listDocuments()).find((d) => d.kind === "pptx")?.id ?? "";
      });
      expect(deckId).not.toBe("");
      await openDocumentAt(window, { documentId: deckId });
      const viewer = window.getByTestId("viewer").last();
      await expect(viewer.getByTestId("viewer-slides")).toHaveAttribute("data-drawn", "yes");
      await viewer
        .getByTestId("viewer-slide-editor")
        .first()
        .locator('[data-shape-id="4"]')
        .first()
        .click();
      await window.keyboard.press("Shift+ArrowRight");
      await expect
        .poll(async () => Buffer.compare(await readFile(deckPath), SAMPLE_DECK))
        .not.toBe(0);

      await openViewerVersions(window, viewer);
      await expect(popover).toBeVisible();
      await expect(popover).toContainText(t("versions.actor.original"));
      await shot(window, `deck-list-${language}-light`);
      if (SCREENSHOTS) {
        await setTheme(window, "dark");
        await shot(window, `deck-list-${language}-dark`);
        await setTheme(window, "light");
      }
      await pointAndClick(
        window,
        popover.getByTestId("version-row").last().locator("button.version-row"),
      );
      await expect(viewer.getByTestId("version-top-bar")).toBeVisible();
      await pointAndClick(window, viewer.getByTestId("version-bar-put-back"));
      await expect.poll(async () => Buffer.compare(await readFile(deckPath), SAMPLE_DECK)).toBe(0);

      // 3. PDF changed on disk: dated chip, read-only list footer, text-only open, no Put back.
      const pdfPath = join(sources, "Lease.pdf");
      await writeFile(pdfPath, buildPdf([{ lines: ["Rent is 4100 per month in 2025."] }]));
      await window.evaluate(async (path) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.addDocuments([path]);
      }, pdfPath);
      await expectReadyDocuments(window, 2);
      const pdfDoc = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.listDocuments()).find((d) => d.kind === "pdf") ?? null;
      });
      if (!pdfDoc) throw new Error("PDF Document not found.");

      // Keep the first PDF version's text by citing it in a Note, then update the PDF on disk.
      const citeDoc = new Y.Doc();
      const para = new Y.XmlElement("paragraph");
      para.setAttribute("id", crypto.randomUUID());
      const cite = new Y.XmlElement("citation");
      cite.setAttribute("documentId", pdfDoc.id);
      cite.setAttribute("documentName", pdfDoc.name);
      cite.setAttribute("contentHash", pdfDoc.contentHash);
      cite.setAttribute("pageFrom", "1");
      cite.setAttribute("pageTo", "1");
      cite.setAttribute("quote", "Rent is 4100 per month in 2025.");
      const textNode = new Y.XmlText();
      textNode.insert(0, "Lease clause: ");
      para.insert(0, [textNode, cite]);
      citeDoc.getXmlFragment("blocks").insert(0, [para]);
      const citeUpdate = Array.from(Y.encodeStateAsUpdate(citeDoc));
      await window.evaluate(async (update) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const note = await bridge.createMind({ title: "Lease notes" });
        await bridge.applyMindUpdate(note.id, new Uint8Array(update));
        await bridge.closeMind(note.id);
      }, citeUpdate);
      await writeFile(pdfPath, buildPdf([{ lines: ["Rent is 4500 per month in 2026."] }]));
      const future = new Date(Date.now() + 5000);
      await utimes(pdfPath, future, future);
      await expect
        .poll(
          async () =>
            window.evaluate(async (id) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await bridge.listVersions({ kind: "document", id })).versions.length;
            }, pdfDoc.id),
          { timeout: 15_000 },
        )
        .toBe(2);

      await openDocumentAt(window, { documentId: pdfDoc.id });
      const pdfViewer = window.getByTestId("viewer").last();
      await openViewerVersions(window, pdfViewer);
      await expect(popover).toBeVisible();
      await expect(popover.getByTestId("version-readonly-footer")).toHaveText(
        t("versions.readOnly.footer"),
      );
      await shot(window, `pdf-list-${language}-light`);
      if (SCREENSHOTS) {
        await setTheme(window, "dark");
        await shot(window, `pdf-list-${language}-dark`);
        await setTheme(window, "light");
      }

      await pointAndClick(
        window,
        popover.getByTestId("version-row").last().locator("button.version-row"),
      );
      await expect(pdfViewer.getByTestId("version-top-bar")).toBeVisible();
      await expect(pdfViewer.getByTestId("version-bar-put-back")).toHaveCount(0);
      await expect(pdfViewer.getByTestId("version-text-readonly")).toContainText("4100");
      await pointAndClick(window, pdfViewer.getByTestId("version-bar-back"));
      await expect(pdfViewer.getByTestId("version-top-bar")).toBeHidden();
    } finally {
      await app.close();
    }
  });
}

test("handed PDF old version renders its own bytes and Put back restores them as current", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  let mcp: Client | null = null;
  try {
    await setWindowSize(app, window, 1280, 860);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    const pdfPath = join(sources, "Harbour forecast.pdf");
    await writeFile(pdfPath, buildPdf([{ lines: ["Version one harbour forecast alpha."] }]));
    const { folderId, launch } = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: "Forecasts", description: "" });
      await bridge.setAgentsEnabled(true);
      const codex = await bridge.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [folder.id],
        propose: true,
      });
      if (!codex.launch) throw new Error("Expected agent launch configuration.");
      return { folderId: folder.id, launch: codex.launch };
    });
    mcp = new Client({ name: "handed-pdf-test", version: "1.0.0" });
    await mcp.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
    const handOver = async () => {
      await mcp?.callTool({
        name: "hand_over_file",
        arguments: { path: pdfPath, folderId },
      });
    };
    await handOver();
    await writeFile(pdfPath, buildPdf([{ lines: ["Version two updated forecast beta."] }]));
    await handOver();
    const documentId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const docs = await bridge.listDocuments();
      const doc = docs.find((each) => each.name.includes("Harbour forecast"));
      if (!doc) throw new Error("Expected handed PDF document.");
      return doc.id;
    });
    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listVersions({ kind: "document", id })).versions.length;
          }, documentId),
        { timeout: 15_000 },
      )
      .toBe(2);

    await openDocumentAt(window, { documentId });
    const pdfViewer = window.getByTestId("viewer").last();
    await expect(pdfViewer.locator(".textLayer")).toContainText(
      "Version two updated forecast beta.",
      { timeout: 15_000 },
    );

    await openViewerVersions(window, pdfViewer);
    const popover = window.getByTestId("version-list-popover");
    await expect(popover).toBeVisible();
    await pointAndClick(
      window,
      popover.getByTestId("version-row").last().locator("button.version-row"),
    );
    await expect(pdfViewer.getByTestId("version-top-bar")).toBeVisible();
    await expect(
      pdfViewer.getByTestId("version-readonly-view").locator(".textLayer"),
    ).toContainText("Version one harbour forecast alpha.", { timeout: 15_000 });
    await expect(
      pdfViewer.getByTestId("version-readonly-view").locator(".textLayer"),
    ).not.toContainText("Version two updated forecast beta.");

    await pointAndClick(window, pdfViewer.getByTestId("version-bar-put-back"));
    await expect(pdfViewer.getByTestId("version-top-bar")).toBeHidden();
    await expect(pdfViewer.locator(".textLayer")).toContainText(
      "Version one harbour forecast alpha.",
      { timeout: 15_000 },
    );
  } finally {
    await mcp?.close();
    await app.close();
  }
});

test("old Note version blocks ⋯ menu and ⌘K live actions and leaves current Note byte-for-byte unchanged", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);

    await newMind(window);
    const editor = window.getByTestId("mind-editor").first();
    await expect(editor).toBeVisible();
    await editor.click();
    await window.keyboard.type("Quarterly Note");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Earlier draft alpha.");

    const mindId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const minds = await bridge.listMinds();
      const id = minds[0]?.id ?? "";
      await bridge.saveCheckpoint(id, "export");
      return id;
    });
    expect(mindId).not.toBe("");

    await editor.click();
    await window.keyboard.press("Enter");
    await window.keyboard.type("Current draft beta.");
    await expect(editor).toContainText("Current draft beta.");
    const bytesBefore = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveCheckpoint(id, "export");
      return Array.from((await bridge.openMind(id)).state);
    }, mindId);

    // Open the older version read-only.
    await pointAndClick(window, window.getByTestId("version-chip").first());
    const popover = window.getByTestId("version-list-popover");
    await expect(popover).toBeVisible();
    await pointAndClick(
      window,
      popover.getByTestId("version-row").last().locator("button.version-row"),
    );
    await expect(window.getByTestId("version-top-bar")).toBeVisible();
    await expect(window.getByTestId("version-note-readonly")).toContainText("Earlier draft alpha.");

    // Tab strip Export button is hidden while viewing an old version.
    await expect(window.getByTestId("export-menu")).toHaveCount(0);

    // ⋯ menu offers only version-scoped actions (Versions, Put back, Back to current),
    // never Check, Tie out, Style, Print, Export, Duplicate, or Delete.
    await pointAndClick(window, window.getByTestId("page-menu"));
    const menu = window.getByTestId("page-actions");
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId("page-versions")).toBeVisible();
    await expect(menu.getByTestId("page-version-put-back")).toBeVisible();
    await expect(menu.getByTestId("page-version-back")).toBeVisible();
    for (const forbidden of [
      "mind.check",
      "mind.tieOut",
      "mind.exportMenu",
      "mind.print",
      "mind.duplicate",
      "mind.delete",
      "page-style",
    ]) {
      await expect(menu.getByTestId(forbidden)).toHaveCount(0);
    }
    await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // ⌘K must not offer live-Note Check, Tie out, Insert TOC, Insert table, Style, New tab, Print, or Export.
    const blockedCommands: ReadonlyArray<{ query: string; id: string }> = [
      { query: "Check", id: "mind.check" },
      { query: "Tie out", id: "mind.tieOut" },
      { query: "Insert table of contents", id: "mind.tableOfContents" },
      { query: "Insert table", id: "table.insert" },
      { query: "Style", id: "mind.style" },
      { query: "New tab in this note", id: "noteTab.new" },
      { query: "Print", id: "mind.print" },
      { query: "Export", id: "mind.exportMenu" },
    ];
    for (const { query, id } of blockedCommands) {
      await window.keyboard.press("ControlOrMeta+k");
      const search = window.getByTestId("palette-search");
      await expect(search).toBeFocused();
      await search.fill(query);
      await expect(
        window.locator(`[data-testid="palette-item"][data-key="command:${id}"]`),
      ).toHaveCount(0);
      await window.keyboard.press("Escape");
      await expect(search).toBeHidden();
    }

    // Return via Back to current in the ⋯ menu and verify the live Note is byte-for-byte unchanged.
    await pointAndClick(window, window.getByTestId("page-menu"));
    await expect(menu).toBeVisible();
    await pointAndClick(window, menu.getByTestId("page-version-back"));
    await expect(window.getByTestId("version-top-bar")).toBeHidden();
    await expect(editor).toContainText("Current draft beta.");

    const bytesAfter = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return Array.from((await bridge.openMind(id)).state);
    }, mindId);
    expect(bytesAfter).toEqual(bytesBefore);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  for (const differentDay of [false, true]) {
    test(`restored autosave line at the narrowest window (${language}, ${differentDay ? "another day" : "same day"})`, async () => {
      const { app, window } = await launchApp(dataDir, { home });
      try {
        await setWindowSize(app, window, 900, 560);
        await dismissChatSetup(window);
        await setLanguage(window, language);
        await newMind(window);
        const editor = window.getByTestId("mind-editor").first();
        await editor.click();
        await window.keyboard.type("First saved draft.");
        const first = await window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const id = (await bridge.listMinds())[0]?.id ?? "";
          const checkpoint = await bridge.saveCheckpoint(id, "idle");
          return { id, checkpoint: checkpoint.id };
        });
        await editor.click();
        await window.keyboard.press("Enter");
        await window.keyboard.type("Second saved draft.");
        await window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.saveCheckpoint(id, "idle");
        }, first.id);
        // Among the widest times a day has, whenever the spec runs: 12:48 am, or midnight while
        // today's 12:48 am is still to come, since a saved version is never later than now.
        const source = new Date();
        if (differentDay) source.setDate(source.getDate() - 1);
        source.setHours(0, 48, 0, 0);
        if (source.getTime() >= Date.now()) source.setHours(0, 0, 0, 0);
        const sourceAt = source.toISOString();
        const sourceDb = openDatabase(join(dataDir, "incarnamind.db"));
        try {
          sourceDb.run("UPDATE mind_checkpoints SET created_at = ? WHERE id = ?", [
            sourceAt,
            first.checkpoint,
          ]);
        } finally {
          sourceDb.close();
        }
        await editor.click();
        await window.keyboard.press("Enter");
        await window.keyboard.type("Current draft.");
        await window.evaluate(async ({ id, checkpoint }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return bridge.putBackVersion({ kind: "mind", id }, checkpoint);
        }, first);
        await runFromPalette(window, translate(language, "versions.command"));
        const popover = window.getByTestId("version-list-popover");
        const line = popover.locator(".version-row-meta").filter({
          hasText: language === "en" ? "Put back from " : "的版本恢复",
        });
        await expect(line).toBeVisible();
        await expect(line.locator(".version-row-actor")).toContainText(
          differentDay ? formatDateTime(sourceAt, language) : formatTime(sourceAt, language),
        );
        await expect(line.locator(".version-row-time")).toBeVisible();
        await expect(line.locator("..").getByTestId("version-check-badge")).toBeVisible();
        const checkLine = async (meta: typeof line, actorFit: "fits" | "cut" | "either") => {
          const dimensions = await meta.evaluate((node) => {
            const actor = node.querySelector<HTMLElement>(".version-row-actor");
            const time = node.querySelector<HTMLElement>(".version-row-time");
            if (!actor || !time) throw new Error("Missing version text");
            return {
              actorWidth: actor.clientWidth,
              actorNeeded: actor.scrollWidth,
              timeWidth: time.clientWidth,
              timeNeeded: time.scrollWidth,
              timeRight: time.getBoundingClientRect().right,
              lineRight: node.getBoundingClientRect().right,
              text: node.textContent,
              title: node.getAttribute("title"),
            };
          });
          expect(dimensions.timeWidth).toBeGreaterThanOrEqual(dimensions.timeNeeded);
          expect(dimensions.timeRight).toBeLessThanOrEqual(dimensions.lineRight + 1);
          expect(dimensions.title).toBe(dimensions.text);
          if (actorFit === "fits")
            expect(dimensions.actorWidth).toBeGreaterThanOrEqual(dimensions.actorNeeded);
          if (actorFit === "cut")
            expect(dimensions.actorNeeded).toBeGreaterThan(dimensions.actorWidth);
        };
        await checkLine(line, differentDay ? "either" : "fits");
        const still = test
          .info()
          .outputPath(`autosave-${language}-${differentDay ? "another-day" : "same-day"}.png`);
        await window.screenshot({ path: still, animations: "disabled" });
        await test
          .info()
          .attach(`autosave-${language}-${differentDay ? "another-day" : "same-day"}`, {
            path: still,
            contentType: "image/png",
          });
        const currentId = await window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (
            (await bridge.listVersions({ kind: "mind", id })).versions.find((v) => v.current)?.id ??
            ""
          );
        }, first.id);
        expect(currentId).not.toBe("");
        await window.keyboard.press("Escape");
        await expect(popover).toBeHidden();
        const request =
          "Explain the entire history of the harbour and every vessel that visited it.";
        const db = openDatabase(join(dataDir, "incarnamind.db"));
        try {
          db.run(
            "UPDATE mind_checkpoints SET actor_kind = 'ai', agent = 'Example AI', request = ? WHERE id = ?",
            [request, currentId],
          );
        } finally {
          db.close();
        }
        await window.evaluate(
          async ({ id, versionId }) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            await bridge.renameVersion({ kind: "mind", id }, versionId, "Current draft");
          },
          { id: first.id, versionId: currentId },
        );
        await runFromPalette(window, translate(language, "versions.command"));
        const aiLine = popover.locator(".version-row-meta").filter({ hasText: request });
        await expect(aiLine).toBeVisible();
        await expect(aiLine.locator("..").getByTestId("version-check-badge")).toBeVisible();
        await checkLine(aiLine, "cut");
        const aiRow = aiLine.locator("..");
        const aiTitle = (await aiRow.locator(".version-row-title").textContent())?.trim() ?? "";
        const aiMeta = (await aiLine.textContent())?.trim() ?? "";
        const aiBadge =
          (await aiRow.getByTestId("version-check-badge").textContent())?.trim() ?? "";
        await expect(aiRow).toHaveAccessibleName(`${aiTitle} ${aiMeta} ${aiBadge}`);
        const aiStill = test
          .info()
          .outputPath(`long-ai-${language}-${differentDay ? "another-day" : "same-day"}.png`);
        await window.screenshot({ path: aiStill, animations: "disabled" });
        await test
          .info()
          .attach(`long-ai-${language}-${differentDay ? "another-day" : "same-day"}`, {
            path: aiStill,
            contentType: "image/png",
          });
      } finally {
        await app.close();
      }
    });
  }
}
