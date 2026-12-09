import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge, RecordCiteResult } from "../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const RAWS = ["Smith Dep. 45:3–12", "Ex. 7 at 3", "Dkt. 41 at 5", "PL-000123"] as const;
const TEXT = RAWS.join(" ");
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

function at(raw: string): { from: number; to: number } {
  const from = TEXT.indexOf(raw);
  if (from < 0) throw new Error(`Missing record cite ${raw}`);
  return { from, to: from + raw.length };
}

async function makeSources() {
  await mkdir(join(sources, "a"), { recursive: true });
  await mkdir(join(sources, "b"), { recursive: true });
  const record = buildPdf(
    Array.from({ length: 9 }, (_, index) => ({
      lines: [`Record page ${index + 1}`, `The record's passage on physical page ${index + 1}.`],
    })),
  );
  const duplicate = buildPdf(
    Array.from({ length: 5 }, (_, index) => ({
      lines: [
        `Duplicate filing page ${index + 1}`,
        index === 4 ? "The docket entry supports the source choice." : "Another docket page.",
      ],
    })),
  );
  const paths = {
    record: join(sources, "Record.pdf"),
    a: join(sources, "a", "Duplicate filing.pdf"),
    b: join(sources, "b", "Duplicate filing.pdf"),
  };
  await Promise.all([
    writeFile(paths.record, record),
    writeFile(paths.a, duplicate),
    writeFile(paths.b, duplicate),
  ]);
  return paths;
}

async function setup(window: Page, language: "en" | "zh-CN") {
  const paths = await makeSources();
  await addDocuments(window, [paths.record, paths.a, paths.b]);
  const documents = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const byPath = (path: string) => {
    const document = documents.find((each) => each.path === path);
    if (!document) throw new Error(`No Document for ${path}`);
    return document;
  };
  const [recordPath, duplicateAPath, duplicateBPath] = await Promise.all([
    realpath(paths.record),
    realpath(paths.a),
    realpath(paths.b),
  ]);
  const record = byPath(recordPath);
  const duplicateA = byPath(duplicateAPath);
  const duplicateB = byPath(duplicateBPath);
  expect(duplicateA.id).not.toBe(duplicateB.id);
  expect(duplicateA.contentHash).toBe(duplicateB.contentHash);
  expect(duplicateA.name).toBe(duplicateB.name);

  await setLanguage(window, language);
  await newMind(window);
  const mindId = await window.getByTestId("mind-pane").first().getAttribute("data-mind-id");
  if (!mindId) throw new Error("No Mind id");
  const location = {
    kind: "page",
    from: 4,
    to: 4,
    printed: { from: "45", to: "45" },
    lines: { from: 3, to: 12 },
  } as const;
  const cites: RecordCiteResult[] = [
    {
      raw: RAWS[0],
      ...at(RAWS[0]),
      outcome: "supported",
      documentId: record.id,
      documentName: record.name,
      contentHash: record.contentHash,
      location,
      pageFrom: 4,
      pageTo: 4,
      passage: "The deposition passage supports notice.",
    },
    {
      raw: RAWS[1],
      ...at(RAWS[1]),
      outcome: "partly",
      documentId: record.id,
      documentName: record.name,
      contentHash: record.contentHash,
      location: { kind: "page", from: 3, to: 3 },
      pageFrom: 3,
      pageTo: 3,
      passage: "The exhibit says delivery was attempted.",
      covered: "the delivery attempt",
      uncovered: "receipt by the defendant",
    },
    {
      raw: RAWS[2],
      ...at(RAWS[2]),
      outcome: "choose",
      location: { kind: "page", from: 5, to: 5 },
      candidates: [
        { id: duplicateA.id, name: duplicateA.name },
        { id: duplicateB.id, name: duplicateB.name },
      ],
    },
    {
      raw: RAWS[3],
      ...at(RAWS[3]),
      outcome: "not-found",
      documentId: record.id,
      documentName: record.name,
      contentHash: record.contentHash,
      location: { kind: "page", from: 8, to: 8 },
      pageFrom: 8,
      pageTo: 8,
      passage: "The resolved cited page does not state the damages figure.",
      nearby: {
        location: { kind: "page", from: 9, to: 9, lines: { from: 5, to: 9 } },
        pageFrom: 9,
        pageTo: 9,
        passage: "The nearby lines state the damages figure.",
      },
    },
  ];
  const attrs = {
    id: "check-record-cites",
    request: "request-record-cites",
    action: "check-against-documents",
    state: "supported",
    reason: null,
    detail: null,
    providerId: null,
    modelId: "claude-code",
    text: TEXT,
    evidence: {
      passageId: "overall-passage",
      documentId: record.id,
      documentName: record.name,
      contentHash: record.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page", from: 1, to: 1 },
      quote: "The record supports the sentence overall.",
      check: "found",
      checkReason: null,
    },
    says: null,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    recordCites: cites,
    checkedAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const editor = window.getByTestId("mind-editor");
  await editor.evaluate(
    (dom, input) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: input.text,
            marks: [{ type: "claimCheck", attrs: input.attrs }],
          },
        ],
      });
    },
    { text: TEXT, attrs },
  );
  await expect(window.getByTestId("claim-mark")).toHaveCount(1);
  // Its overall check is Supported, but a cite that is Choose or Not found never sits under that glyph.
  await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "unsupported");
  return { mindId, duplicateA, duplicateB };
}

async function openCard(window: Page) {
  await pointAndClick(window, window.getByTestId("claim-mark"));
  const card = window.getByTestId("claim-card");
  await expect(card).toBeVisible();
  return card;
}

async function screenshot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

test("the narrow Chinese card keeps raw English cites and picker keyboard focus without overflowing", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  // Shorter than the card with all four cites: it must fit the room under its mark (#1741).
  await setWindowSize(app, window, 900, 640);
  const { duplicateA, duplicateB } = await setup(window, "zh-CN");
  const card = await openCard(window);
  const t = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

  expect(await card.getByTestId("record-cite-raw").allTextContents()).toEqual(RAWS);
  const outcomes = [
    "claim.state.supported",
    "claim.recordCites.partly",
    "claim.recordCites.choose",
    "claim.recordCites.not-found",
  ] as const;
  const labels = card.getByTestId("record-cite-outcome");
  for (const [index, key] of outcomes.entries()) {
    await expect(labels.nth(index)).toHaveText(t(key));
  }
  await expect(card.getByTestId("record-cite-nearby-location")).toContainText(
    t("location.page", { range: "9" }),
  );
  const choose = card.getByTestId("record-cite-choose");
  await choose.focus();
  await window.keyboard.press("Enter");
  const picker = window.getByTestId("record-cite-source-picker");
  const search = window.getByTestId("record-cite-source-search");
  await expect(search).toBeFocused();
  const options = picker.getByTestId("record-cite-source-option");
  await expect(options.nth(0)).toHaveAttribute("data-document-id", duplicateA.id);
  await expect(options.nth(1)).toHaveAttribute("data-document-id", duplicateB.id);
  await expect(options.nth(0)).toContainText("…/a/Duplicate filing.pdf");
  await screenshot(window, "record-cites-picker-narrow-zh");
  await window.keyboard.press("Escape");
  await expect(choose).toBeFocused();
  await expect(card).toBeVisible();

  const fits = await card.evaluate((element) => {
    const box = element.getBoundingClientRect();
    // The card scrolls inside its popover, so its own width is where a sideways overflow shows.
    const inner = element.querySelector(".claim-card");
    if (!inner) throw new Error("The claim card isn't showing.");
    return {
      horizontal: inner.scrollWidth <= inner.clientWidth,
      left: box.left >= 0,
      right: box.right <= globalThis.innerWidth,
      top: box.top >= 0,
      bottom: box.bottom <= globalThis.innerHeight,
      entries: [...element.querySelectorAll('[data-testid="record-cite"]')].every(
        (entry) => entry.scrollWidth <= entry.clientWidth,
      ),
    };
  });
  expect(fits).toEqual({
    horizontal: true,
    left: true,
    right: true,
    top: true,
    bottom: true,
    entries: true,
  });
  await screenshot(window, "record-cites-narrow-zh");
  await app.close();
});
