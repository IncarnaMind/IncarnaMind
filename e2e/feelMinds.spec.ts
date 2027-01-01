import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAll } from "./all";
import {
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  mindWrittenBefore,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  showCountWhileWriting,
} from "./app";
import { endFeel, startFeel } from "./feel";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  checkAndCiteInNote,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

let dataDir: string;
let sources: string;
let binDir: string;
let homeDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  homeDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(homeDir);
  await removeDataFolder(scenarioDir);
});

const editorOf = (window: import("@playwright/test").Page) =>
  window.locator('[data-testid="mind-editor"]:visible');

test("first open, a Question, its Citation, and the Mind checked", async () => {
  test.setTimeout(150_000);
  await writeFile(
    join(sources, "Tides.pdf"),
    buildPdf([
      {
        lines: [
          "Harbour times",
          "Harbours publish the times of high water every 12 months.",
          "Spring tides come at new moon and at full moon.",
        ],
      },
    ]),
  );
  const shim = await installOwnAiDriverShim(binDir);
  const run = await startFeel(dataDir, "first-open", {
    home: homeDir,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);

  await feel.step("connect own AI", async () => {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
  });
  await feel.step("add a Document", async () => {
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await expectReadyDocuments(window, 1);
  });
  await feel.step("new Mind", async () => {
    await pointAndClick(window, window.getByTestId("plus-menu"));
    await pointAndClick(window, window.getByTestId("plus-new-mind"));
    await expect(editorOf(window)).toBeFocused();
  });
  await feel.expectFocus("new Mind", editorOf(window));
  await feel.step(
    "write a line",
    async () => {
      await window.keyboard.type("Harbour notes");
      await window.keyboard.press("Enter");
      await window.keyboard.type("Harbours publish the times of high water every 6 months.");
      await expect(editorOf(window)).toContainText("every 6 months");
    },
    { actedOn: "mind-editor" },
  );

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    via: "files",
    entries: [
      {
        text: "Harbours publish the times of high water every 12 months.",
      },
    ],
  });
  await feel.step("ask a Question", async () => {
    await askNoteOwnAi(window, "When do harbours publish the times of high water?");
    await checkAndCiteInNote(window);
    await expect(editorOf(window).getByTestId("citation-chip").first()).toBeVisible();
  });
  await window.getByTestId("note-ask-input").focus();
  const chip = editorOf(window).getByTestId("citation-chip").first();
  // Clicking a Citation opens the cited Document in a group beside the Note, which intentionally
  // moves the Note pane and its anchored cards when paint lands >500 ms after the click (#5269).
  await feel.step(
    "open a Citation",
    async () => {
      await pointAndClick(window, chip);
      await expect(window.getByTestId("citation-card")).toBeVisible();
    },
    {
      moves: [
        "tab-group",
        "note-controls",
        "mind-pane",
        "note-ask-box",
        "applied-change-card",
        "applied-change-narrow",
        "citation-card",
      ],
    },
  );
  await feel.step("close the Citation", async () => {
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("citation-card")).toBeHidden();
  });
  // Clicking a chip in the Note leaves focus in the editor, so closing finds it there still.
  await feel.expectFocus("close the Citation", editorOf(window));

  await writeOwnAiCheckConfig(scenarioDir, {
    truth: [
      {
        match: "every 6 months",
        verdict: "contradicted",
        sourceQuote: "Harbours publish the times of high water every 12 months.",
        explanation: "Tides.pdf states every 12 months, not every 6 months.",
      },
    ],
  });
  await feel.step("check the Mind", async () => {
    await pointAndClick(window, editorOf(window));
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("check this note");
    await pointAndClick(
      window,
      window.getByTestId("palette-item").filter({ hasText: "Checks this note" }).first(),
    );
    await expect(window.getByTestId("palette")).toBeHidden();
  });
  await feel.expectFocus("check the Mind", editorOf(window));

  await feel.step("open the Check card", async () => {
    // The one Check runs from its one press; its card opens from the Check button when it is done.
    const noteGroup = window.getByTestId("tab-group").filter({ has: editorOf(window) });
    await expect(noteCheck(noteGroup)).not.toHaveAttribute("data-state", "check", {
      timeout: 30_000,
    });
    const card = await checkCard(window, noteGroup, { stopTimeout: 30_000 });
    await expect(card.getByTestId("check-card-head")).toHaveAttribute(
      "data-stage",
      /^(done|clean)$/,
      {
        timeout: 30_000,
      },
    );
  });

  await endFeel(run);
});

test("typing in a long Mind, its count shown", async () => {
  test.setTimeout(150_000);
  const run = await startFeel(dataDir, "typing-long-mind");
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  const paragraph = (index: number) =>
    `Paragraph ${index}: ${Array.from({ length: 48 }, (_, word) => ["harbour", "tide", "cargo", "pier", "weather", "arrival"][word % 6]).join(" ")}.`;
  await mindWrittenBefore(
    window,
    "Harbour log",
    Array.from({ length: 100 }, (_, index) => ({ note: paragraph(index + 1) })),
  );

  await feel.step("open the long Mind", async () => {
    await openFromAll(window, "Harbour log", false);
    await expect(editorOf(window)).toContainText("Paragraph 1:");
  });
  await feel.step("show word count", async () => {
    await showCountWhileWriting(window);
  });

  await feel.step(
    "type at the start",
    async () => {
      await pointAndClick(window, editorOf(window).getByText("Paragraph 1:"));
      await window.keyboard.press("End");
      await window.keyboard.type(" The pilot boarded at dawn and the tug came alongside at seven.");
      await expect(editorOf(window)).toContainText("came alongside at seven.");
    },
    { actedOn: "mind-editor" },
  );
  await feel.step("scroll down", async () => {
    const box = await editorOf(window).boundingBox();
    if (!box) throw new Error("The Mind isn't showing.");
    await window.mouse.move(box.x + box.width / 2, box.y + 300);
    for (let turn = 0; turn < 8; turn++) await window.mouse.wheel(0, 900);
    await expect(editorOf(window).getByText("Paragraph 1:")).not.toBeInViewport();
  });
  const shown = await editorOf(window).evaluate(
    (editor) =>
      [...editor.querySelectorAll("p")]
        .find((paragraph) => paragraph.getBoundingClientRect().top > 300)
        ?.textContent?.split(":")[0] ?? "",
  );
  await feel.step(
    "type further down",
    async () => {
      await pointAndClick(window, editorOf(window).getByText(`${shown}:`));
      await window.keyboard.press("End");
      await window.keyboard.type(" Rain at noon; the crane stopped for an hour.");
      await expect(editorOf(window)).toContainText("stopped for an hour.");
    },
    { actedOn: "mind-editor" },
  );
  await feel.step(
    "delete a word",
    async () => {
      for (let key = 0; key < 6; key++) await window.keyboard.press("Backspace");
      await expect(editorOf(window)).toContainText("stopped for an ");
    },
    { actedOn: "mind-editor" },
  );

  await endFeel(run);
});

test("the User's own AI writes into the Mind, then Undo", async () => {
  test.setTimeout(150_000);
  const shim = await installOwnAiDriverShim(binDir);
  const run = await startFeel(dataDir, "own-ai-writes", {
    home: homeDir,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await mindWrittenBefore(window, "Q3 review", [
    { heading: "Summary" },
    { note: "The quarter was good. Sales rose and the margin held." },
  ]);
  await openFromAll(window, "Q3 review", false);
  await expect(editorOf(window)).toContainText("The quarter was good.");

  await writeOwnAiScenario(scenarioDir, {
    mode: "propose-existing",
    changes: [{ paragraph: "¶end+", text: "## Risks\n\nThe supplier is late." }],
  });
  await feel.step("ask for a section", async () => {
    await askNoteOwnAi(window, "Add a section on the risks");
    await expect(editorOf(window)).toContainText("The supplier is late.", { timeout: 20_000 });
  });
  await feel.step("Undo in the Mind", async () => {
    await pointAndClick(window, editorOf(window).getByText("The quarter was good."));
    await window.keyboard.press("ControlOrMeta+z");
    await expect(editorOf(window)).not.toContainText("The supplier is late.");
  });

  await endFeel(run);
});
