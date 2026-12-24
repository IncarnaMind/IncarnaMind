import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  contentsControl,
  fieldOver,
  LIST_FIELDS,
  listControl,
} from "../tests/helpers/citationFields";
import { buildPdf } from "../tests/helpers/pdf";
import {
  type CrossrefWork,
  type OpenAlexWork,
  type ReferenceServices,
  startReferenceServices,
} from "../tests/helpers/referenceServices";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
} from "./ownAiStandIn";

/*
 * Checking a checked file's reference list: the line under its
 * claims says what looking the references up sends, by its button, so
 * clicking it is the consent; then it flags the reference Crossref has no
 * work for. A local stand-in answers for Crossref. Set INCARNAMIND_SCREENSHOTS
 * to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const LSTM: CrossrefWork = {
  DOI: "10.1162/neco.1997.9.8.1735",
  title: ["Long Short-Term Memory"],
  author: [
    { family: "Hochreiter", given: "Sepp" },
    { family: "Schmidhuber", given: "Jürgen" },
  ],
  issued: { "date-parts": [[1997, 11, 1]] },
};
const DEEP: CrossrefWork = {
  DOI: "10.1038/nature14539",
  title: ["Deep learning"],
  author: [
    { family: "LeCun", given: "Yann" },
    { family: "Bengio", given: "Yoshua" },
    { family: "Hinton", given: "Geoffrey" },
  ],
  issued: { "date-parts": [[2015, 5, 27]] },
};
const INVENTED =
  "Marlowe, T. (2019). Quantum gradient folding in recurrent attention lattices. J. Imagined Results, 4.";
/** A conference paper Crossref has no record of, which OpenAlex holds. */
const FEW_SHOT: OpenAlexWork = {
  id: "https://openalex.org/W3030163527",
  doi: "https://doi.org/10.48550/arxiv.2005.14165",
  display_name: "Language Models are Few-Shot Learners",
  publication_date: "2020-05-28",
  authorships: [{ author: { display_name: "Tom B. Brown" } }],
};

/** A sentence that names an author and a year, which the reference check never sends (#4382). */
const SMITH = "Smith, J. (2025) reported that 511 vessels called at Berth 1.";

/**
 * A short paper someone else wrote, with a reference list holding one invented work, and a sentence
 * after its entries.
 */
const ENTRIES = [
  "Hochreiter, S., & Schmidhuber, J. (1997). Long short-term memory. Neural Computation.",
  "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature. doi:10.1038/nature14539.",
  INVENTED,
  "Brown, T., et al. (2020). Language models are few-shot learners. Advances in NeurIPS, 33.",
];
const PAPER = buildPdf([
  { lines: ["Memory in networks", "Recurrent networks remember what came before."] },
  { lines: ["References", ...ENTRIES, SMITH] },
]);

/** The same paper as a draft in Word, whose own bibliography is one content control. */
const DRAFT = wordFile({
  body: [
    contentsControl(fieldOver('TOC \\o "1-3"', ["1 Memory in networks 1"])),
    paragraph("Memory in networks", { style: "Heading1" }),
    paragraph("Recurrent networks remember what came before [1]."),
    listControl(
      `${paragraph("References", { style: "Heading1" })}${fieldOver(
        LIST_FIELDS.Word,
        ENTRIES.map((entry, at) => `[${at + 1}] ${entry}`),
      )}`,
    ),
  ].join(""),
});

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
let services: ReferenceServices;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
  services = await startReferenceServices({ works: [LSTM, DEEP], openalex: [FEW_SHOT] });
});
test.afterEach(async () => {
  await services.close();
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

/**
 * Launches with the own-AI stand-in and the Crossref stand-in, and checks the paper. With `answers`,
 * the stand-in names the Blocks of the reference list that read as a cited work (#4382); without,
 * it gives no answer about the list.
 */
async function verifyPaper(
  width: number,
  answers = true,
  paper = { name: "Memory paper.pdf", bytes: PAPER },
) {
  await writeFile(join(sources, paper.name), paper.bytes);
  await writeFile(
    join(scenarioDir, "check.json"),
    JSON.stringify(answers ? { references: "entries" } : {}),
  );
  const claude = await installOwnAiDriverShim(ownBin);
  const { app, window } = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    referenceLookup: services.url,
  });
  await setWindowSize(app, window, width, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await assertNoBuiltInChatModel(window);
  // A note of the User's own to check the paper against.
  await writeFile(
    join(sources, "Reading notes.md"),
    "# Reading notes\n\nRecurrent networks remember what came before.\n",
  );
  await addDocuments(window, [join(sources, paper.name), join(sources, "Reading notes.md")]);
  await openDocumentFromAll(window, paper.name.replace(/\.\w+$/, ""));
  // One press checks the paper (#4170); its card holds the references line.
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await pointAndClick(window, check);
  await expect(check).not.toHaveAttribute("data-state", /^(check|checking)$/, { timeout: 60_000 });
  if (!(await window.getByTestId("file-check-card").isVisible()))
    await pointAndClick(window, check);
  await expect(window.getByTestId("references-line")).toBeVisible();
  return { app, window };
}

/** Records each consent request the core raises from now on. */
async function recordConsentRequests(window: Page) {
  await window.evaluate(() => {
    const scope = globalThis as unknown as { incarnamind: CoreBridge; asked: string[] };
    scope.asked = [];
    scope.incarnamind.on("consent.requested", (request) => scope.asked.push(request.flow.id));
  });
  return () => window.evaluate(() => (globalThis as unknown as { asked: string[] }).asked);
}

test("a checked file's references are looked up, and the invented one is flagged", async () => {
  const { app, window } = await verifyPaper(1440);
  const asked = await recordConsentRequests(window);

  const line = window.getByTestId("references-line");
  await expect(window.getByTestId("file-check-references-left-out")).toHaveText(
    "4 reference entries aren’t checked as sentences.",
  );
  await expect(line.getByTestId("references-sends")).toHaveText(
    "Sends 4 references, as written, to Crossref, OpenAlex or arXiv.",
  );
  // The model said the sentence after the entries is one: nothing more to say about it.
  await expect(window.getByTestId("references-withheld")).toHaveCount(0);
  await screenshot(window, "references-start-en");
  await pointAndClick(window, line.getByTestId("references-check"));

  await expect(line.getByTestId("references-done")).toHaveText(
    "Checked 4 references·1 not in Crossref or OpenAlex",
  );
  // The one that needs a look comes first, with the found ones folded into one disclosure row.
  const listed = window.getByTestId("reference-check");
  await expect(listed).toHaveCount(1);
  const flagged = listed.first();
  await expect(flagged).toHaveAttribute("data-mark", "not-listed");
  await expect(flagged).toContainText("Not in Crossref or OpenAlex");
  await expect(flagged).toContainText("Quantum gradient folding");
  await expect(flagged).toContainText("the work may still exist");
  // Opening the folded found row reveals the found works with their service, record and DOI.
  const foundToggle = window.getByTestId("references-found-toggle");
  await expect(foundToggle).toContainText("3 found");
  await pointAndClick(window, foundToggle);
  await expect(listed).toHaveCount(4);
  await expect(listed.nth(1)).toHaveAttribute("data-mark", "found");
  await expect(listed.nth(1)).toContainText("Found in Crossref");
  await expect(listed.nth(3)).toContainText("Found in OpenAlex");
  await expect(listed.nth(3)).toContainText("Language models are few-shot learners");
  const record = window.getByTestId("reference-record").first();
  await expect(record).toContainText(
    "Long Short-Term Memory · Hochreiter, Sepp; Schmidhuber, Jürgen · 1997",
  );
  await expect(record.getByTestId("reference-doi")).toHaveAttribute(
    "href",
    "https://doi.org/10.1162/neco.1997.9.8.1735",
  );
  await screenshot(window, "references-flagged-en");
  // Its DOI opens the work in the browser.
  await pointAndClick(window, record.getByTestId("reference-doi"));
  await expect.poll(() => urlsOpened(app)).toEqual(["https://doi.org/10.1162/neco.1997.9.8.1735"]);
  // Clicking it is the consent: nothing asked; only the references went, one a request.
  expect(await asked()).toEqual([]);
  expect(services.requests.length).toBeGreaterThanOrEqual(3);
  for (const request of services.requests) {
    expect(decodeURIComponent(request.path)).not.toContain("Recurrent networks remember");
    expect(decodeURIComponent(request.path).replace(/\+/g, " ")).not.toContain("511 vessels");
  }

  // Hide folds the list away and Show brings it back; Check again asks the services once more.
  const toggle = line.getByTestId("references-toggle");
  await expect(toggle).toHaveText("Hide");
  await pointAndClick(window, toggle);
  await expect(listed).toHaveCount(0);
  await expect(toggle).toHaveText("Show");
  await pointAndClick(window, toggle);
  await expect(flagged).toBeVisible();
  const asks = services.requests.length;
  await pointAndClick(window, line.getByTestId("references-again"));
  await expect.poll(() => services.requests.length).toBeGreaterThan(asks);
  await expect(line.getByTestId("references-done")).toHaveText(
    "Checked 4 references·1 not in Crossref or OpenAlex",
  );
  await expect(flagged).toHaveAttribute("data-mark", "not-listed");

  // Shown by keyboard too: the entry shows its place in the paper.
  await flagged.focus();
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("file-check-card")).toBeHidden();
  await app.close();
});

test("the list Word keeps as its own in a draft is looked up, and each entry opens at its place", async () => {
  const { app, window } = await verifyPaper(1440, true, {
    name: "Memory draft.docx",
    bytes: DRAFT,
  });
  const line = window.getByTestId("references-line");
  await expect(line.getByTestId("references-sends")).toHaveText(
    "Sends 4 references, as written, to Crossref, OpenAlex or arXiv.",
  );
  await pointAndClick(window, line.getByTestId("references-check"));
  const flagged = window.getByTestId("reference-check").first();
  await expect(flagged).toContainText("Quantum gradient folding");
  await pointAndClick(window, flagged);
  await expect(window.getByTestId("file-check-card")).toBeHidden();
  await expect(
    window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
  ).toContainText("Marlowe");
  await app.close();
});

test("in Chinese and a narrow window, with no answer about the list, and in local mode, where it says why and offers the way out", async () => {
  const { app, window } = await verifyPaper(900, false);
  await setLanguage(window, "zh-CN");
  await window.evaluate(async () => {
    await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true);
  });

  const local = window.getByTestId("references-local-mode");
  await expect(local).toContainText("无法查询参考文献：已开启“所有内容都留在这台电脑上”");
  await screenshot(window, "references-local-zh");
  await pointAndClick(window, local.getByTestId("references-local-mode-off"));

  const line = window.getByTestId("references-line");
  // With no answer about the list, nothing is left out of the sentence check, the entries are sent
  // by their shape, and the sentence after them is held back and counted.
  await expect(window.getByTestId("file-check-references-left-out")).toHaveCount(0);
  await expect(line.getByTestId("references-sends")).toHaveText(
    "会把 4 条参考文献的原文发送给 Crossref、OpenAlex 或 arXiv。",
  );
  const withheld = window.getByTestId("references-withheld");
  await expect(withheld).toHaveText("另有 1 行可能是参考文献，不会发送。");
  await setWindowSize(app, window, 1440, 900);
  await window.screenshot({ path: test.info().outputPath("references-withheld-zh.png") });
  await setLanguage(window, "en");
  await expect(withheld).toHaveText("1 other line may be a reference. It isn’t sent.");
  await window.screenshot({ path: test.info().outputPath("references-withheld-en.png") });
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 900);
  await pointAndClick(window, line.getByTestId("references-check"));
  await expect(line.getByTestId("references-done")).toHaveText(
    "已核对 4 条参考文献·1 条在 Crossref 和 OpenAlex 中都没有",
  );
  await expect(window.getByTestId("reference-check").first()).toContainText(
    "Crossref 和 OpenAlex 中都没有",
  );
  await screenshot(window, "references-flagged-zh");
  for (const request of services.requests) {
    expect(decodeURIComponent(request.path).replace(/\+/g, " ")).not.toContain("511 vessels");
  }
  // Narrow, the line wraps rather than overflowing the check badge's card it is in.
  const lineBox = await line.boundingBox();
  const cardBox = await window.getByTestId("file-check-card").boundingBox();
  expect((lineBox?.x ?? 0) + (lineBox?.width ?? 0)).toBeLessThanOrEqual(
    (cardBox?.x ?? 0) + (cardBox?.width ?? 0) + 1,
  );
  await app.close();
});

test("Stop ends a check; offline, it stops at the first failure with one problem and Try again", async () => {
  const { app, window } = await verifyPaper(1440);
  const line = window.getByTestId("references-line");

  // A slow Crossref: Stop ends the check where it is, and nothing more is asked.
  const slow = services.pause();
  await pointAndClick(window, line.getByTestId("references-check"));
  await expect(line.getByTestId("references-progress")).toBeVisible();
  await slow.reached;
  await pointAndClick(window, line.getByTestId("references-stop"));
  await expect(line.getByTestId("references-check")).toBeVisible();
  slow.release();
  expect(services.requests).toHaveLength(1);

  // Offline: one request fails, the rest aren't sent, and one problem says so.
  services.fail("unreachable");
  await pointAndClick(window, line.getByTestId("references-check"));
  const stopped = window.getByTestId("references-stopped");
  await expect(stopped).toContainText("Crossref couldn’t be reached.");
  await expect(window.getByTestId("reference-check")).toHaveCount(0);
  expect(services.requests).toHaveLength(2);
  await screenshot(window, "references-offline-en");

  // Back online, Try again checks them.
  services.fail(null);
  await pointAndClick(window, stopped.getByTestId("references-try-again"));
  await expect(line.getByTestId("references-done")).toHaveText(
    "Checked 4 references·1 not in Crossref or OpenAlex",
  );
  await expect(stopped).toHaveCount(0);
  await app.close();
});
