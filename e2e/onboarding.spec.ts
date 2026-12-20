import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  documentsInAll,
  expectDocumentAdded,
  expectDocumentCount,
  expectDocumentStatus,
  expectNoteCount,
  openAll,
} from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  exampleRow,
  examplesMenu,
  expectHomeInFront,
  expectReadyDocuments,
  frontMind,
  gettingStarted,
  launchApp,
  leaveFirstOpen,
  leaveText,
  linkedFolderRow,
  newMind,
  openExample,
  paletteFound,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

/**
 * Moves the mouse onto an element as a person does, in steps, checks that it
 * is what is under the pointer there (nothing covers it), and clicks.
 * `atX`: that far into it from its left edge, instead of its middle;
 * `through`: it lets the pointer through to what is under it, which is clicked.
 */
async function pointAndClick(
  window: Page,
  target: Locator,
  { atX, through = false }: { atX?: number; through?: boolean } = {},
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  const x = box.x + (atX ?? box.width / 2);
  const y = box.y + box.height / 2;
  await window.mouse.move(x, y, { steps: 8 });
  const hit = await target.evaluate(
    (element, [px, py]) => {
      const under = document.elementFromPoint(px as number, py as number);
      return under !== null && (under === element || element.contains(under));
    },
    [x, y],
  );
  expect(hit).toBe(!through);
  await window.mouse.click(x, y);
}

/** Words a newcomer shouldn't meet on the first screens: the left column of #763's glossary. */
const JARGON = [
  /\bindex(?:es|ed|ing)?\b/i,
  /\bPassages?\b/,
  /\bMCP\b/,
  /\bchat model/i,
  /\bembedding/i,
  /\brerank/i,
  /\bproviders?\b/i,
  /\blocal mode\b/i,
  /\bOCR\b/,
  /\btokens?\b/i,
  /\bstdio\b/,
  /\bendpoint/i,
  /\bOAuth\b/,
  /\b(?:claude|gpt|qwen|llama|gemini|deepseek)[\w.]*[-:][\w.:-]+/i,
  /索引|嵌入|重排序|重新排序|对话模型|提供商|本地模式/,
];

/** Each region's text, as shown, has none of the glossary's words. */
async function expectPlainWords(regions: Locator[]): Promise<void> {
  for (const region of regions) {
    const text = await region.innerText();
    for (const word of JARGON) expect(text, `${word} on the first screens`).not.toMatch(word);
  }
}

test("a first run's example, opened from its row, is the credit paper with no model set up: its Citations are found and open the PDF at the quote, and its wrong figure's card says what the results say", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await setWindowSize(app, window, 1440, 900);
  await assertNoBuiltInChatModel(window);

  const pane = window.getByTestId("mind-pane");
  await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
    "Draft: credit committee paper",
  );
  // One line above the foot says it is an example, with its one wrong figure (#3791).
  await expect(window.getByTestId("example-line")).toContainText("An example.");
  await expect(window.getByTestId("example-show-mismatch")).toHaveText(
    "Show the figure that doesn’t match",
  );
  await expectReadyDocuments(window, 2);
  // No model needed: no setup over it, and no "set up a chat model" notice in it.
  await expect(window.getByTestId("chat-setup")).toBeHidden();
  await expect(pane.getByTestId("chat-readiness")).toHaveCount(0);

  const answer = pane.getByTestId("answer");
  await expect(answer.getByTestId("answer-example")).toHaveText("Example Answer · no model needed");
  // Both Citations are checked against the Documents' text: the quotes are found.
  const checks = pane.getByTestId("mind-editor").getByTestId("citation-chip");
  await expect(checks).toHaveCount(2);
  await expect(checks.nth(0)).toHaveAttribute("data-check", "found", { timeout: 20_000 });
  await expect(checks.nth(1)).toHaveAttribute("data-check", "found", { timeout: 20_000 });
  // The draft's wrong figure is already checked: contradicted.
  const mark = pane.getByTestId("claim-mark");
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveAttribute("data-check", "contradicted");

  // The example's red ≠: its card says what the results say, and quotes them where they say it.
  await pointAndClick(window, mark);
  const card = window.getByTestId("claim-card");
  await expect(card.getByTestId("claim-badge")).toHaveAttribute("data-check", "contradicted");
  await expect(card.getByTestId("claim-says")).toHaveText(
    "The Q3 results say gross margin was 38.6%, not 36.8%.",
  );
  await expect(card.getByTestId("claim-where")).toHaveText(
    "Northwind Retail · Q3 2026 results · p. 1",
  );
  await expect(card.getByTestId("claim-quote")).toHaveText(
    "Group gross margin was 38.6%, down from 40.3% a year earlier, with online the main drag.",
  );
  await window.keyboard.press("Escape");

  // A Citation opens the results at the page it quotes, the quote highlighted.
  await pointAndClick(window, checks.nth(0));
  await expect(window.getByTestId("citation-card")).toBeVisible();
  await expect(window.getByTestId("viewer-title")).toHaveText("Northwind Retail · Q3 2026 results");
  await expect(window.getByTestId("pdf-page-number")).toHaveValue("1");
  const highlight = window
    .getByTestId("viewer")
    .locator('[data-page-number="1"] [data-quote-highlight]');
  await expect(highlight.first()).toBeInViewport();
  await expect
    .poll(async () => (await highlight.allTextContents()).join(""))
    .toContain("Net debt to EBITDA was 3.1 times");
  await window.keyboard.press("Escape");

  // The example's line offers the User's own files, in place.
  const addOwn = window.getByTestId("example-line").getByTestId("example-add-own");
  await expect(addOwn).toHaveText("Add your own files");
  await pointAndClick(window, addOwn);
  const ways = window.getByTestId("example-add-items");
  await expect(ways.getByRole("menuitem")).toHaveText(["Add Documents…", "Link a folder…"]);
  await expect(ways.getByRole("menuitem").first()).toBeFocused();
  await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
    "Draft: credit committee paper",
  );
  await expect(window.getByTestId("chat-setup")).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(addOwn).toBeFocused();
  await setLanguage(window, "zh-CN");
  await expect(addOwn).toHaveText("添加你自己的文件");
  await pointAndClick(window, addOwn);
  await expect(ways.getByRole("menuitem")).toHaveText(["添加文档…", "关联文件夹…"]);
  await window.keyboard.press("Escape");

  await setLanguage(window, "en");
  await openAll(window);
  await expect(exampleRow(window)).toHaveCount(1);
  await expect(exampleRow(window).getByTestId("example-chip")).toHaveCount(0);
  await expect(documentsInAll(window).getByTestId("all-open")).toHaveText([
    /Northwind Retail · (Q3 2026 results|Senior facilities agreement \(excerpt\))/,
    /Northwind Retail · (Q3 2026 results|Senior facilities agreement \(excerpt\))/,
  ]);
  // The example’s Linked folder is no Linked folder of the User’s, and never a Folder (#1942,
  // #3613).
  await expect(window.locator("[data-linked-folder-id]")).toHaveCount(0);
});

test("removing the examples deletes the example Mind, its Documents and the copies of their files, and they aren't made again", async () => {
  const first = await launchApp(dataDir, { examples: true });
  await openExample(first.window);
  const window = first.window;
  await assertNoBuiltInChatModel(window);
  await leaveFirstOpen(window);

  await pointAndClick(window, (await examplesMenu(window)).getByTestId("examples-remove"));
  await expectNoteCount(window, 0);
  await expectDocumentCount(window, 0);
  await expect(linkedFolderRow(window, "Examples")).toHaveCount(0);
  await pointAndClick(window, window.getByTestId("sidebar-home"));
  await expectHomeInFront(window);
  // Moving on from the example: the empty Home says asking needs the User's AI (#3767).
  await expect(window.getByTestId("home-ask-no-ai")).toBeVisible();
  await expect
    .poll(() =>
      access(join(dataDir, "Examples")).then(
        () => "there",
        () => "gone",
      ),
    )
    .toBe("gone");
  await first.app.close();

  const again = await launchApp(dataDir, { examples: true });
  await expect(again.window.getByTestId("home")).toBeVisible();
  await expectNoteCount(again.window, 0);
  await again.window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.createExamples();
  });
  await expectNoteCount(again.window, 1);
  await again.app.close();
});

test("with no model and no AI connected, the footer never asks for a model to tag, even once a Document of the User's own carries a Tag (#1942, #3767)", async () => {
  const own = join(sources, "Harbour notes.md");
  await writeFile(own, "# Harbour notes\n\nThe harbour master publishes the tide tables.\n");
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  await leaveFirstOpen(window);
  const notice = window.getByTestId("sidebar-footer").getByTestId("tagging-waiting");

  // No Document is tagged by itself (#4169): no model is asked for.
  await expectDocumentAdded(window, "Northwind Retail", { timeout: 30_000 });
  await expect(notice).toHaveCount(0);

  await window.getByTestId("add-documents-input").setInputFiles([own]);
  await expectDocumentAdded(window, "Harbour notes");
  await expect(notice).toHaveCount(0);

  // A Tag of the User's own: the notice comes.
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [document] = (await bridge.listDocuments()).filter(
      (each) => each.name === "Harbour notes",
    );
    const tag = await bridge.createTag({ name: "Harbour", description: "" });
    if (document) await bridge.addTagToDocuments([document.id], tag.id);
  });
  await expect
    .poll(() =>
      window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const tags = await bridge.listTags();
        return tags.some((each) => each.name === "Harbour");
      }),
    )
    .toBe(true);
  // No model to tag is chosen here, so nothing asks for one (#3767).
  const footer = window.getByTestId("sidebar-footer");
  await expect(footer).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(footer).not.toContainText("Tags need an AI model");
  await setLanguage(window, "zh-CN");
  await expect(footer).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(footer).not.toContainText("打标签需要 AI 模型");
  await app.close();
});

test("an empty Mind of one's own shows no start guide once the example was seen, and its own Question counts as one asked", async () => {
  await writeFile(
    join(sources, "Harbour notes.md"),
    "# Harbour notes\n\nThe harbour master publishes the tide tables every January.\n",
  );
  const shim = await installOwnAiDriverShim(binDir);
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "reply",
    entries: [{ text: "The tide tables are published every January." }],
    reply: "The tide tables are published every January.",
  });
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await openExample(window);
    await expect(window.getByTestId("example-line")).toBeVisible();

    await newMind(window);
    await dismissChatSetup(window);
    // The example has been seen: an empty note of one's own shows no second guide (#1940).
    const editor = frontMind(window).getByTestId("mind-editor");
    await expect(window.getByTestId("start-guide")).toHaveCount(0);
    await expect(editor).not.toContainText("Start in three steps");
    await expect(editor).not.toContainText("Connect an app…");

    await window
      .getByTestId("add-documents-input")
      .setInputFiles([join(sources, "Harbour notes.md")]);
    await expect.poll(() => gettingStarted(window)).toMatchObject({ indexed: true });

    await connectOwnAiStandIn(window);
    await askNoteOwnAi(window, "When are the tide tables published?", { openReply: true });
    await expect(window.getByTestId("note-column-reply").last()).toContainText(
      "published every January",
    );
    await expect.poll(() => gettingStarted(window)).toMatchObject({ askedOwn: true });
    await expect(editor.getByTestId("question")).toHaveCount(0);
    await expect(window.getByTestId("start-guide")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("the first screens and the example's line speak plainly, and an empty note of one's own shows no start guide, in English and Chinese (#766)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  const pane = window.getByTestId("mind-pane");
  const checks = pane.getByTestId("mind-editor").getByTestId("citation-chip");
  await expect(checks.nth(0)).toHaveAttribute("data-check", "found", { timeout: 20_000 });
  // With no model and no AI connected there is no assistant: the example's foot says how to ask (#3767).
  await expect(window.getByTestId("assistant")).toBeHidden();
  const firstScreen = [
    window.getByTestId("sidebar"),
    window.getByTestId("example-line"),
    window.getByTestId("note-ask-no-ai"),
  ];
  await expectPlainWords(firstScreen);
  await expect(window.getByTestId("mind-editor").locator("h1")).toHaveText(
    "Draft: credit committee paper",
  );
  await expect(window.getByTestId("chat-setup")).toBeHidden();

  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 760);
  await expect(window.getByTestId("example-add-own")).toHaveText("添加你自己的文件");
  await expectPlainWords(firstScreen);
  await newMind(window);
  await dismissChatSetup(window);
  // The example has been seen: an empty note of one's own shows no guide (#1940).
  await expect(window.getByTestId("start-guide")).toHaveCount(0);
  await setLanguage(window, "en");
  await expectPlainWords([window.getByTestId("sidebar")]);
});

test("Remove the examples or a deleted example ends the first open, after a restart too (#123)", async () => {
  // With no model and no AI connected, the shell has no assistant: one line says how to ask (#3767).
  const shellIsBack = async (window: Page) => {
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(
      window
        .locator(
          '[data-testid="home-ask-no-ai"], [data-testid="home-foot-no-ai"], [data-testid="note-ask-no-ai"]',
        )
        .first(),
    ).toBeVisible();
    await expect(window.getByTestId("assistant")).toBeHidden();
    await expect(window.getByTestId("ask-pill")).toHaveCount(0);
    await expect(window.getByTestId("sidebar").getByTestId("sidebar-status")).toHaveCount(1);
  };
  const removing = await createDataFolder();
  const second = await launchApp(removing, { examples: true });
  await assertNoBuiltInChatModel(second.window);
  await pointAndClick(
    second.window,
    (await examplesMenu(second.window)).getByTestId("examples-remove"),
  );
  await expectNoteCount(second.window, 0);
  await dismissChatSetup(second.window);
  await shellIsBack(second.window);
  await second.app.close();
  const afterRemoving = await launchApp(removing, { examples: true });
  await dismissChatSetup(afterRemoving.window);
  await shellIsBack(afterRemoving.window);
  await afterRemoving.app.close();
  await removeDataFolder(removing);

  const deleting = await createDataFolder();
  const third = await launchApp(deleting, { examples: true });
  await openExample(third.window);
  await expect(third.window.getByTestId("example-line")).toBeVisible();
  await third.window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const { mindId } = await bridge.getExamples();
    if (mindId) await bridge.deleteMind(mindId);
  });
  await third.app.close();
  const afterDeleting = await launchApp(deleting, { examples: true });
  await dismissChatSetup(afterDeleting.window);
  await shellIsBack(afterDeleting.window);
  await afterDeleting.app.close();
  await removeDataFolder(deleting);
});

test("with the User's own AI connected, a first checked Citation from the User's own file takes four steps (#3767)", async () => {
  const notes = join(sources, "Harbour notes.md");
  await writeFile(
    notes,
    "# Harbour notes\n\nThe harbour master publishes the tide tables every Monday morning.\n",
  );
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await connectOwnAiStandIn(window);
    await expectHomeInFront(window);
    const taken: string[] = [];
    const step = async (name: string, action: () => Promise<unknown>) => {
      taken.push(name);
      await action();
    };

    await step("drop the file", () =>
      window.getByTestId("add-documents-input").setInputFiles([notes]),
    );
    await expectDocumentStatus(window, "Harbour notes");
    const docId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listDocuments()).find((each) => each.name === "Harbour notes")?.id ?? "";
    });
    expect(docId).not.toBe("");
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId,
          quoteMatch: "every Monday morning",
          citeQuote: "The harbour master publishes the tide tables every Monday morning.",
          text: "The tide tables are published every Monday morning {{H}}.",
        },
      ],
      reply: "Added the tide-table schedule to the Note.",
    });

    const homeInput = window.getByTestId("home-ask-input");
    await step("focus Home input", () => homeInput.click());
    await expect(homeInput).toBeFocused();
    await step("type the Question", () =>
      window.keyboard.type("When does the harbour master publish the tide tables?"),
    );
    await step("Enter", () => window.keyboard.press("Enter"));

    const citation = frontMind(window)
      .getByTestId("mind-editor")
      .getByTestId("citation-chip")
      .first();
    await expect(citation).toHaveAttribute("data-check", "found", { timeout: 30_000 });
    await expect(citation).toHaveAttribute("aria-label", /Harbour notes/);
    expect(taken).toHaveLength(4);
  } finally {
    await app.close();
  }
});

test("scrolled to the end, the example's last line sits above the Note foot (#1027)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  const foot = window.getByTestId("note-ask-no-ai");
  for (const [width, height] of [
    [1440, 900],
    [1100, 760],
  ] as const) {
    await setWindowSize(app, window, width, height);
    await expect(foot).toBeVisible();
    await window
      .getByTestId("mind-pane")
      .evaluate((pane) => pane.parentElement?.scrollTo({ top: pane.parentElement.scrollHeight }));
    const lastLine = window.getByTestId("mind-editor").locator(":scope > *").last();
    await expect
      .poll(async () => {
        const line = await lastLine.boundingBox();
        const ask = await foot.boundingBox();
        return line && ask ? ask.y - (line.y + line.height) : null;
      })
      .toBeGreaterThanOrEqual(0);
  }
  await app.close();
});

test("the example has no hint at its end, and asking beside it leaves the example untouched (#1940, #3791)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "reply",
    entries: [{ text: "Online gross margin was the main drag in Q3." }],
    reply: "Online gross margin was the main drag in Q3.",
  });
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await acceptPlainTextKeys(window);
    await openExample(window);
    const editor = window.getByTestId("mind-editor");
    // The example is asked at its foot, as a Note of one's own is: no line at its end says ⌘J.
    await expect(window.getByTestId("example-line")).toBeVisible();
    await expect(window.getByTestId("end-hint")).toHaveCount(0);
    await expect(editor.getByTestId("question")).toHaveCount(1);

    await connectOwnAiStandIn(window);
    await askNoteOwnAi(window, "What was the online gross margin in Q3?", { openReply: true });
    await expect(window.getByTestId("note-column-reply").last()).toContainText(
      "Online gross margin was the main drag",
    );
    await expect(editor.getByTestId("question")).toHaveCount(1);
    await expect(editor.locator('[data-origin="conversation"]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("the Examples row's ⋯ offers the other examples in an order picked once per install; each opens in a new tab and is made once (#123)", async () => {
  const first = await launchApp(dataDir, { examples: true });
  await openExample(first.window);
  const { app, window } = first;
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1100, 720);
  await expect(window.getByTestId("example-line")).toBeVisible();

  const groupsShown = async () =>
    (await examplesMenu(window))
      .getByTestId("example-more-link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("data-group")));
  const choose = async (group: string) => {
    const menu = await examplesMenu(window);
    await pointAndClick(window, menu.locator(`[data-group="${group}"]`));
    await expect(menu).toBeHidden();
  };
  const tabs = window.getByTestId("mind-tab").getByTestId("tab-title");
  await expect(tabs).toHaveCount(1);
  const order = await groupsShown();
  expect([...order].sort()).toEqual(["contracts", "meetings", "papers", "reports"]);
  await window.keyboard.press("Escape");

  // Contracts opens beside the first example, which stays in its own tab.
  await choose("contracts");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveText("Draft: credit committee paper");
  await expectNoteCount(window, 2);
  expect(await groupsShown()).toEqual(order);
  await window.keyboard.press("Escape");

  // From the first example again, Contracts shows the one made, not a second.
  await pointAndClick(window, tabs.first());
  await choose("contracts");
  await expectNoteCount(window, 2);
  await expect(tabs).toHaveCount(2);
  await app.close();

  // The same order after a restart.
  const again = await launchApp(dataDir, { examples: true });
  const credit = again.window.getByTestId("mind-tab").getByTestId("tab-title").first();
  await expect(credit).toHaveText("Draft: credit committee paper");
  const menu = await examplesMenu(again.window);
  expect(
    await menu
      .getByTestId("example-more-link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("data-group"))),
  ).toEqual(order);
  await again.app.close();
});

test("Remove the examples removes every example Mind made, and Undo brings them back (#123)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  const menu = await examplesMenu(window);
  await pointAndClick(window, menu.locator('[data-group="papers"]'));
  await expectNoteCount(window, 2);

  await pointAndClick(window, (await examplesMenu(window)).getByTestId("examples-remove"));
  await expectNoteCount(window, 0);
  await dismissChatSetup(window);
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  await expectNoteCount(window, 2);
  await app.close();
});

test("Undo after Remove the examples brings back the same Minds and Documents, and leaves nothing of them in Recently deleted (#1292)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  const menu = await examplesMenu(window);
  await pointAndClick(window, menu.locator('[data-group="papers"]'));
  await expectNoteCount(window, 2);
  await expectReadyDocuments(window, 5);

  const held = () =>
    window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [minds, linkedFolders, documents, deleted] = await Promise.all([
        core.listMinds(),
        core.listLinkedFolders(),
        core.listDocuments(),
        core.listDeleted(),
      ]);
      return {
        minds: minds.map((each) => each.id).sort(),
        linkedFolders: linkedFolders.map((each) => each.id).sort(),
        documents: documents.map((each) => each.id).sort(),
        deleted: deleted.map((each) => `${each.kind}:${each.id}`),
      };
    });
  const before = await held();
  expect(before.minds).toHaveLength(2);
  expect(before.documents).toHaveLength(5);

  await pointAndClick(window, (await examplesMenu(window)).getByTestId("examples-remove"));
  await expectNoteCount(window, 0);
  // What Undo has to take back: the Minds wait in Recently deleted, until it does.
  expect((await held()).deleted).toHaveLength(2);

  await dismissChatSetup(window);
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  await expectNoteCount(window, 2);
  // Settled first: an embedding or a scan still running after Undo could change what is held.
  await expectReadyDocuments(window, 5);
  await expect.poll(held).toEqual({ ...before, deleted: [] });
  const back = await held();
  expect(back.minds).toHaveLength(before.minds.length);
  expect(back.linkedFolders).toHaveLength(before.linkedFolders.length);
  expect(back.documents).toHaveLength(before.documents.length);
  expect(back.deleted).toEqual([]);
  await app.close();
});

const paletteItems = paletteFound;

async function askPalette(window: Page, text: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(text);
}

const helpItem = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const found = Menu.getApplicationMenu()
      ?.items.flatMap((menu) => menu.submenu?.items ?? [])
      .find((each) => each.id === "examples.show");
    return found ? { label: found.label, visible: found.visible } : null;
  });

test("the Examples row's ⋯ removes the examples with Undo, and the commands show only in the right state (#123)", async () => {
  const { app, window } = await launchApp(dataDir, { examples: true });
  await openExample(window);
  await assertNoBuiltInChatModel(window);
  await expect(window.getByTestId("example-line")).toBeVisible();

  await askPalette(window, "the examples");
  await expect(paletteItems(window)).toHaveText([/Remove the examples/]);
  await window.keyboard.press("Escape");
  await expect.poll(() => helpItem(app)).toMatchObject({ visible: false });

  await pointAndClick(window, (await examplesMenu(window)).getByTestId("examples-remove"));
  await expectNoteCount(window, 0);
  await expect(window.getByTestId("undo-line").getByTestId("undo-message")).toHaveText(
    "Removed the examples",
  );
  await dismissChatSetup(window);
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  await expectNoteCount(window, 1);

  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.press("Escape");
  await askPalette(window, "Remove the examples");
  await paletteItems(window).first().click();
  await expectNoteCount(window, 0);

  await expect
    .poll(() => helpItem(app))
    .toEqual({
      label: "Show the examples again",
      visible: true,
    });
  await askPalette(window, "the examples");
  await expect(paletteItems(window).first()).toHaveText(/Show the examples again/);
  await expect(paletteItems(window).filter({ hasText: /^Remove the examples/ })).toHaveCount(0);
  await window.keyboard.press("Escape");

  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()
      ?.items.flatMap((menu) => menu.submenu?.items ?? [])
      .find((each) => each.id === "examples.show")
      ?.click();
  });
  await expectNoteCount(window, 1);
  await expect(window.getByTestId("undo-line").getByTestId("undo-message")).toHaveText(
    "Showed the examples",
  );
  await expect.poll(() => helpItem(app)).toMatchObject({ visible: false });
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
  await expectNoteCount(window, 0);
  await app.close();
});
