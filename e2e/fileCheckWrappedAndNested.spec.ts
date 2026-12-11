import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import * as Y from "yjs";
import { type CoreBridge, MIND_CONTENT_FIELD } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import { wordFile } from "../tests/helpers/word";
import { openDocumentFromAll, openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  saveProviderUnasked,
  setWindowSize,
  writeNote,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * End-to-end checks for #4241 / #4245:
 * 1. A real multi-line PDF (plain wrap, hyphenated wrap, 3-line wrap, and line-end sentence)
 *    checked through pdf.js TextLayer draws every wrapped sentence's mark on screen, and opening
 *    a wrapped Passage from the reason highlights it across the line break in the source PDF.
 * 2. Nested claims starting on runs of different font size (1-2px vertical offset) stagger their
 *    margin marks so both buttons receive clicks and each opens its own Claim card.
 * 3. A stored no-provider Check problem on a Note clears automatically through CheckBadge as soon
 *    as a cloud provider is saved while consent is still needed.
 */

const SOURCE_PDF = buildPdf([
  {
    lines: [
      "Harbour reference",
      "Spring tides happen at new moon",
      "and at full moon.",
      "Harbours publish the international",
      "times of high water every 12 months.",
    ],
  },
]);

const WRAPPED_REPORT = buildPdf([
  {
    lines: [
      "Harbour report",
      "Spring tides happen at new moon",
      "and at full moon.",
      "Harbours publish the inter-",
      "national times of high water every 6 months.",
      "Penguins nest on the",
      "northern harbour cliffs",
      "throughout winter.",
      "Costs fell by 3%.",
    ],
  },
]);

const NESTED_SIZED_WORD = wordFile({
  body: [
    "<w:p>",
    '<w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">In 2025, </w:t></w:r>',
    '<w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>harbours published high water every 6 months</w:t></w:r>',
    '<w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve"> across all ports.</w:t></w:r>',
    "</w:p>",
  ].join(""),
});

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

test("multi-line PDF: every wrapped sentence shows its mark on screen and its reason highlights the wrapped Passage", async () => {
  await writeFile(join(sources, "Harbour source.pdf"), SOURCE_PDF);
  await writeFile(join(sources, "Wrapped report.pdf"), WRAPPED_REPORT);
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await addDocuments(window, [
      join(sources, "Harbour source.pdf"),
      join(sources, "Wrapped report.pdf"),
    ]);

    await openDocumentFromAll(window, "Wrapped report");
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await expect(check).toHaveAttribute("data-state", "check");
    await pointAndClick(window, check);
    await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
    await window.keyboard.press("Escape");

    // Verify pdf.js actually emitted <br> between lines in the text layer
    const brCount = await window.locator(".textLayer br").count();
    expect(brCount).toBeGreaterThanOrEqual(4);

    // Every one of the 4 sentences (plain wrap, hyphenated wrap, 3-line wrap, line-end) must be marked
    const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
    await expect(marks).toHaveCount(4);
    const domMarks = await window.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("mark[data-file-check]")].map((el) => ({
        id: el.dataset.fileCheck ?? "",
        text: el.textContent ?? "",
      })),
    );
    const byId = new Map<string, string>();
    for (const m of domMarks) byId.set(m.id, `${byId.get(m.id) ?? ""} ${m.text}`.trim());
    const joined = [...byId.values()];
    expect(joined.some((t) => t.includes("Spring tides") && t.includes("full moon"))).toBe(true);
    expect(joined.some((t) => t.includes("inter-") && t.includes("every 6 months"))).toBe(true);
    expect(joined.some((t) => t.includes("Penguins") && t.includes("throughout winter"))).toBe(
      true,
    );
    expect(joined.some((t) => t.includes("Costs fell by 3%"))).toBe(true);

    // Open the contradicted wrapped sentence's card and jump to its wrapped Passage in Harbour source.pdf
    const contradicted = marks.and(window.locator('[data-check="contradicted"]')).first();
    await pointAndClick(window, contradicted);
    const claimCard = window.getByTestId("claim-card");
    await expect(claimCard).toBeVisible();
    const sourceLink = claimCard.getByTestId("claim-open-quote").first();
    await expect(sourceLink).toBeVisible();
    await pointAndClick(window, sourceLink);
    await expect(window.locator("[data-quote-highlight]").first()).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test("nested claims on runs of different font sizes stagger margin marks so both can be clicked and open their own card", async () => {
  await writeFile(join(sources, "Harbour source.pdf"), SOURCE_PDF);
  await writeFile(join(sources, "Nested sized.docx"), NESTED_SIZED_WORD);
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await addDocuments(window, [
      join(sources, "Harbour source.pdf"),
      join(sources, "Nested sized.docx"),
    ]);

    const docs = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const wordDoc = docs.find((d) => d.kind === "docx");
    expect(wordDoc).toBeDefined();

    await openDocumentFromAll(window, "Nested sized");
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await pointAndClick(window, check);
    await expect(check).not.toHaveAttribute("data-state", /^(check|checking)$/, {
      timeout: 30_000,
    });
    await window.keyboard.press("Escape");

    // Replace the file's persisted CheckDoc with two nested contradicted claims on the same line
    // (outer starts on the 16pt run, inner starts on the 9pt run so their vertical tops differ by ~1-2px)
    const checkDoc = await window.evaluate(async (docId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const found = await bridge.readCheckDoc({ kind: "file", documentId: docId });
      return found ? { targetId: found.targetId, state: Array.from(found.state) } : null;
    }, wordDoc?.id ?? "");
    expect(checkDoc).not.toBeNull();

    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Uint8Array.from(checkDoc?.state ?? []));
    const blocks = ydoc.getXmlFragment(MIND_CONTENT_FIELD);
    const outerText = "In 2025, harbours published high water every 6 months across all ports.";
    const innerText = "harbours published high water every 6 months";
    const baseCheck = (id: string, text: string, says: string) => ({
      id,
      request: "nested-test",
      action: "check-against-documents",
      state: "contradicted",
      text,
      evidence: null,
      says,
      unsupported: null,
      calculation: null,
      reason: null,
      detail: null,
      providerId: null,
      modelId: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: "2026-12-08T00:00:00.000Z",
    });
    ydoc.transact(() => {
      while (blocks.length > 0) blocks.delete(0, 1);
      const makePara = (text: string, says: string) => {
        const p = new Y.XmlElement("paragraph");
        p.setAttribute("id", randomUUID());
        const t = new Y.XmlText();
        t.insert(0, text, { claimCheck: baseCheck(randomUUID(), text, says) });
        p.insert(0, [t]);
        return p;
      };
      blocks.insert(0, [
        makePara(outerText, "Outer claim differs from the harbour register."),
        makePara(innerText, "Inner claim differs from the 12-month schedule."),
      ]);
    });
    const nextState = Buffer.from(Y.encodeStateAsUpdate(ydoc));
    await app.close();

    const db = new DatabaseSync(join(dataDir, "incarnamind.db"));
    try {
      const updated = db
        .prepare("UPDATE file_checks SET doc = ? WHERE item_id = ?")
        .run(nextState, wordDoc?.id ?? "");
      expect(updated.changes).toBe(1);
    } finally {
      db.close();
    }

    const reopened = await launchApp(dataDir, {
      ownAi: claude,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(reopened.app, reopened.window, 1440, 900);
      await openDocumentFromAll(reopened.window, "Nested sized");

      const marks = reopened.window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks).toHaveCount(2);

      const box0 = await marks.nth(0).boundingBox();
      const box1 = await marks.nth(1).boundingBox();
      expect(box0).not.toBeNull();
      expect(box1).not.toBeNull();
      // Staggered horizontally even though their tops are ~1-2px apart on different font sizes
      expect(Math.abs((box0?.x ?? 0) - (box1?.x ?? 0))).toBeGreaterThanOrEqual(20);

      // Click each mark and verify each opens its own distinct Claim card
      const opened: string[] = [];
      for (let i = 0; i < 2; i++) {
        await pointAndClick(reopened.window, marks.nth(i));
        const card = reopened.window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        opened.push(await card.innerText());
        await reopened.window.keyboard.press("Escape");
        await expect(card).toBeHidden();
      }
      expect(opened.some((t) => t.includes("Outer claim differs"))).toBe(true);
      expect(opened.some((t) => t.includes("Inner claim differs"))).toBe(true);
    } finally {
      await reopened.app.close();
    }
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
});

test("stored no-provider Check problem clears through CheckBadge once a cloud provider is set as default while consent is still needed", async () => {
  await writeFile(join(sources, "Harbour source.pdf"), SOURCE_PDF);
  const { app, window } = await launchApp(dataDir);
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Harbour source.pdf")]);

    // Save Anthropic without making it default and with consent revoked ("needed"):
    // readiness stays { ready: false, reason: "no-provider" }.
    await saveProviderUnasked(window, {
      kind: "anthropic",
      apiKey: "sk-ant-test-key",
      modelId: "claude-haiku-5-5",
      keepDefault: "always",
    });
    const { before, providerId } = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const providers = await bridge.listChatProviders();
      return {
        before: await bridge.getChatReadiness(),
        providerId: providers.find((p) => p.kind === "anthropic")?.id ?? "",
      };
    });
    expect(before).toEqual({ ready: false, reason: "no-provider" });
    expect(providerId).not.toBe("");

    const mindId = await writeNote(window, "No Provider Check", [
      { text: "Spring tides happen at new and full moon." },
    ]);
    await openFromAllByKey(window, `mind:${mindId}`);

    // Press Check with no default provider -> Check card shows the stored no-provider problem
    await pointAndClick(window, noteCheck(window));
    const card = window.getByTestId("check-card");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("checks-problem")).toBeVisible();

    // Choose the saved provider as default: readiness moves directly from no-provider to
    // { ready: true, consent: "needed" } without ever passing through "accepted".
    const after = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({
        user: { chatModel: { providerId: id, modelId: "claude-haiku-5-5" } },
      });
      return bridge.getChatReadiness();
    }, providerId);
    expect(after.ready).toBe(true);
    if (after.ready) expect(after.consent).toBe("needed");

    // CheckBadge's effect must immediately clear the stored no-provider problem!
    await expect(card.getByTestId("checks-problem")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
