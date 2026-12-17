import { chmod, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, SearchScope } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  removeDataFolder,
  setLanguage,
  setWindowSize,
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
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

async function seedDocuments(window: Page, count: number, ai = true): Promise<string[]> {
  const paths: string[] = [];
  for (let index = 0; index < count; index++) {
    const file = join(sources, `Harbour Report ${index + 1}.md`);
    await writeFile(
      file,
      `# Harbour Report ${index + 1}\n\nIt records ${100 + index} ship calls.\n`,
    );
    paths.push(file);
  }
  const ids = await window.evaluate(
    async ({ filePaths, ai }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const added = await bridge.addDocuments(filePaths);
      if (ai) await bridge.setOwnAiProgram("claude-code", true);
      return added.added;
    },
    { filePaths: paths, ai },
  );
  await expectReadyDocuments(window, count);
  return ids;
}

const createNote = (window: Page, scope?: SearchScope): Promise<string> =>
  window.evaluate(async (scope) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.createMind({ title: "Ship calls", headed: true, scope })).id;
  }, scope);

/** A meeting recorded and stopped: its Note's box reads its Transcript. */
async function recordedMeeting(window: Page): Promise<string> {
  const meeting = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const made = await bridge.createMeeting({ folderId: null });
    await bridge.startMeeting({ meetingId: made.id, systemAudio: false });
    return made;
  });
  await expect
    .poll(
      () =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.listMeetings()).find((each) => each.id === id)?.transcript?.lines;
        }, meeting.id),
      { timeout: 35_000 },
    )
    .toBeGreaterThan(0);
  await window.evaluate(async (id) => {
    await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.stopMeeting(id);
  }, meeting.id);
  return meeting.mindId;
}

const scopeOf = (documentIds: string[]): SearchScope => ({
  folderIds: [],
  tagIds: [],
  documentIds,
});

const MODE_FILE = () => join(bin, "mode");

async function launch() {
  const launched = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: MODE_FILE() },
  });
  await acceptPlainTextKeys(launched.window);
  await dismissChatSetup(launched.window);
  await setWindowSize(launched.app, launched.window, 1440, 900);
  return launched;
}

async function openNote(window: Page, mindId: string): Promise<void> {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

const inFront = (window: Page, testId: string) =>
  window.locator(`[data-testid="tab-group"][data-focused] [data-testid="${testId}"]`);

const topOf = async (locator: Locator): Promise<number> =>
  Math.round((await locator.boundingBox())?.y ?? Number.NaN);

const rememberedGone = (window: Page): Promise<string[]> =>
  window.evaluate(
    () => JSON.parse(localStorage.getItem("incarnamind.noteStarters.gone") ?? "[]") as string[],
  );

async function requestsSent(): Promise<string[]> {
  try {
    const raw = await readFile(`${MODE_FILE()}.prompts`, "utf8");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as string);
  } catch {
    return [];
  }
}

test("An empty Note offers what to ask about what its box can read, in both languages and widths", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 21);
    const cases = [
      {
        key: "several",
        mindId: await createNote(window, scopeOf(ids.slice(0, 3))),
        words: ["Summarize these Documents", "What do these Documents disagree on?"],
      },
      {
        key: "one",
        mindId: await createNote(window, scopeOf(ids.slice(0, 1))),
        words: ["Summarize this Document", "What are the key numbers and dates?"],
      },
      {
        key: "over-20",
        mindId: await createNote(window),
        words: ["What are these Documents about?"],
      },
      {
        key: "meeting",
        mindId: await recordedMeeting(window),
        words: ["Write notes from this meeting"],
      },
    ];
    const starters = inFront(window, "note-ask-starter");
    for (const each of cases) {
      await setLanguage(window, "en");
      await setWindowSize(app, window, 1440, 900);
      await openNote(window, each.mindId);
      if (each.key === "meeting" && (await inFront(window, "meeting-write-notes").isVisible())) {
        await expect(starters).toHaveCount(0);
      } else {
        await expect(starters).toHaveText(each.words);
      }
      if (each.key === "several") {
        await starters.first().hover();
        await window.screenshot({
          path: test.info().outputPath("starters-several-en-1440-pointer.png"),
          animations: "disabled",
        });
        await window.mouse.move(0, 0);
      }
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        for (const width of [1440, 900]) {
          await setWindowSize(app, window, width, 900);
          await window.screenshot({
            path: test.info().outputPath(`starters-${each.key}-${lang}-${width}.png`),
            animations: "disabled",
          });
        }
      }
    }
  } finally {
    await app.close();
  }
});

test("A suggestion is reached by Tab after the box and sends as Send would", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 3);
    const mindId = await createNote(window, scopeOf(ids));
    await openNote(window, mindId);
    const starters = inFront(window, "note-ask-starter");
    await expect(starters).toHaveCount(2);
    await inFront(window, "note-ask-input").focus();
    for (let presses = 0; presses < 8; presses++) {
      if (await starters.first().evaluate((each) => each === document.activeElement)) break;
      await window.keyboard.press("Tab");
    }
    await expect(starters.first()).toBeFocused();
    await window.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await requestsSent()).some((each) => each.includes("Summarize these Documents")),
        {
          timeout: 20_000,
        },
      )
      .toBe(true);
    await expect(starters).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Pressed while its AI isn't signed in, a suggestion ends where Send ends, its words kept", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 1);
    await openNote(window, await createNote(window, scopeOf(ids)));
    await writeFile(MODE_FILE(), "signed-out");
    await inFront(window, "note-ask-starter").first().click();
    await expect(inFront(window, "note-ask-problem")).toContainText(
      "Claude Code isn’t signed in on this computer.",
    );
    await expect(inFront(window, "note-ask-input")).toHaveValue("Summarize this Document");
    await expect(inFront(window, "note-ask-starter")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("With no AI program chosen, a Note has no box and so no suggestions", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 3, false);
    await openNote(window, await createNote(window, scopeOf(ids)));
    await expect(inFront(window, "note-ask-no-ai")).toBeVisible();
    await expect(inFront(window, "note-ask-starter")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Suggestions go at the first character in the Note or the box, nothing moves, and they stay gone", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 1);
    const starters = inFront(window, "note-ask-starter");

    const typedInNote = await createNote(window, scopeOf(ids));
    await openNote(window, typedInNote);
    await expect(starters).toHaveCount(2);
    const page = inFront(window, "mind-editor");
    const pageTop = await topOf(page);
    const boxTop = await topOf(inFront(window, "note-ask"));
    await page.click();
    await window.keyboard.press("ControlOrMeta+End");
    await window.keyboard.type("H");
    await expect(starters).toHaveCount(0);
    expect(await topOf(page)).toBe(pageTop);
    expect(await topOf(inFront(window, "note-ask"))).toBe(boxTop);
    await window.keyboard.press("Backspace");
    await expect(starters).toHaveCount(0);

    const typedInBox = await createNote(window, scopeOf(ids));
    await openNote(window, typedInBox);
    await expect(starters).toHaveCount(2);
    await inFront(window, "note-ask-input").fill("W");
    await expect(starters).toHaveCount(0);
    await inFront(window, "note-ask-input").fill("");
    await expect(starters).toHaveCount(0);

    const emptyFolder = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.createLibraryGroup({ name: "Nothing yet", description: "" })).id;
    });
    const neverShown = await createNote(window, {
      folderIds: [emptyFolder],
      tagIds: [],
      documentIds: [],
    });
    await openNote(window, neverShown);
    await expect(inFront(window, "note-ask-input")).toBeVisible();
    await expect(starters).toHaveCount(0);
    await inFront(window, "note-ask-input").fill("W");
    expect((await rememberedGone(window)).sort()).toEqual([typedInBox, typedInNote].sort());
  } finally {
    await app.close();
  }
});

test("A suggestion pressed twice, or both pressed at once, sends one request", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 3);
    const offered = ["Summarize these Documents", "What do these Documents disagree on?"];
    const sentOffered = async () =>
      (await requestsSent()).filter((each) => offered.some((words) => each.includes(words))).length;
    const starters = inFront(window, "note-ask-starter");

    await openNote(window, await createNote(window, scopeOf(ids)));
    await expect(starters).toHaveCount(2);
    await starters.first().dblclick();
    await expect(starters).toHaveCount(0);
    await expect.poll(sentOffered, { timeout: 20_000 }).toBe(1);

    await openNote(window, await createNote(window, scopeOf(ids)));
    await expect(starters).toHaveCount(2);
    await starters.first().evaluate((first) => {
      const rows = first.parentElement?.querySelectorAll("button") ?? [];
      for (const row of rows) row.click();
    });
    await expect(starters).toHaveCount(0);
    await expect.poll(sentOffered, { timeout: 20_000 }).toBe(2);
    await window.waitForTimeout(1_000);
    expect(await sentOffered()).toBe(2);
  } finally {
    await app.close();
  }
});

test("While a request is under way in another Note, an empty Note offers nothing", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launch();
  try {
    const ids = await seedDocuments(window, 3);
    const noteA = await createNote(window, scopeOf(ids));
    const noteB = await createNote(window, scopeOf(ids));
    const input = inFront(window, "note-ask-input");
    await openNote(window, noteA);
    await writeFile(MODE_FILE(), "explain");
    await input.fill("What does this count?");
    await window.keyboard.press("Enter");
    await expect(inFront(window, "note-ask-pill-open")).toBeVisible({ timeout: 20_000 });
    await writeFile(MODE_FILE(), "wait");
    await input.fill("Count the ship calls");
    await window.keyboard.press("Enter");
    await expect(inFront(window, "note-ask-stop")).toBeVisible({ timeout: 20_000 });
    await openNote(window, noteB);
    await expect(input).toBeVisible();
    await expect(inFront(window, "note-ask-starter")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
