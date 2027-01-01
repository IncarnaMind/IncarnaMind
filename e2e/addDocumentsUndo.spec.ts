import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { writeLockedPdf } from "../tests/helpers/lockedPdf";
import { allItem, allItems, expectDocumentCount } from "./all";
import {
  capture,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveText,
  newMind,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  undoMenuItem,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * Adding Documents is a step of its own on the undo stack (#1390): Undo takes out the Documents
 * this add brought in, and nothing else; Redo brings the same ones back.
 */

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

async function textFiles(...names: string[]): Promise<string[]> {
  return Promise.all(
    names.map(async (name) => {
      const path = join(sources, `${name}.txt`);
      await writeFile(path, `${name} notes.\n`);
      return path;
    }),
  );
}

/** The Library as the core has it: each live Document's name and id. */
const library = async (window: Page) =>
  (await coreOf(window)).evaluate(async (core) =>
    (await core.listDocuments())
      .map((each) => ({ name: each.name, id: each.id }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );

/** An older change that stays on the stack by design: a new Folder. */
async function makeFolder(window: Page): Promise<void> {
  await window.getByTestId("plus-menu").click();
  await window.getByTestId("plus-new-folder").click();
  const field = window.getByTestId("folder-rename-field");
  await field.fill("Finance");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
}

const pick = (window: Page, paths: string[]) =>
  window.getByTestId("add-documents-input").setInputFiles(paths);

/** A drop of files from the disk on the sidebar, as Finder or Explorer makes one. */
async function drop(window: Page, paths: string[]): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.dataset.testid = "drop-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("drop-source").setInputFiles(paths);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="drop-source"]');
    const target = document.querySelector('[data-testid="sidebar"]');
    if (!input?.files || !target) throw new Error("No files or no sidebar to drop on.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    }
    input.remove();
  });
}

test("adding Documents offers Undo, ⌘Z takes out what was added, the change before it is next, and Redo brings the same Documents back", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await makeFolder(window);

    await pick(window, await textFiles("Tides", "Moons", "Winds"));
    await expect(window.getByTestId("undo-line")).toContainText("Added 3 Documents");
    await expect.poll(async () => (await library(window)).length).toBe(3);
    const added = await library(window);

    await leaveText(window);
    await expect
      .poll(() => undoMenuItem(app))
      .toEqual({ label: "Undo Add Documents", enabled: true });
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => library(window)).toEqual([]);
    await expectDocumentCount(window, 0);
    await expect.poll(() => undoMenuItem(app)).toEqual({ label: "Undo New Folder", enabled: true });

    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => library(window)).toEqual(added);
    await expectDocumentCount(window, 3);
    await expect(window.getByTestId("undo-line")).toContainText("Added 3 Documents");
  } finally {
    await app.close();
  }
});

test("a file that was in the Library before the add stays after Undo, and an add of files all in already makes no step", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const [tides, moons] = await textFiles("Tides", "Moons");
    await pick(window, [tides as string]);
    await expect(window.getByTestId("undo-line")).toContainText("Added 1 Document");
    await expect.poll(async () => (await library(window)).length).toBe(1);
    const [first] = await library(window);
    await makeFolder(window);

    // Everything in already: no step, so the Folder's is still the one to undo.
    await pick(window, [tides as string]);
    await expect(window.getByTestId("undo-line")).not.toContainText("Added");
    await leaveText(window);
    await expect.poll(() => undoMenuItem(app)).toEqual({ label: "Undo New Folder", enabled: true });

    await pick(window, [tides as string, moons as string]);
    await expect(window.getByTestId("undo-line")).toContainText("Added 1 Document");
    await expect.poll(async () => (await library(window)).length).toBe(2);
    await leaveText(window);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => library(window)).toEqual([first]);
  } finally {
    await app.close();
  }
});

test("dropped files behave the same", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await makeFolder(window);

    await drop(window, await textFiles("Tides", "Moons"));
    await expect(window.getByTestId("undo-line")).toContainText("Added 2 Documents");
    await expect.poll(async () => (await library(window)).length).toBe(2);
    await leaveText(window);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => library(window)).toEqual([]);
    await expect.poll(() => undoMenuItem(app)).toEqual({ label: "Undo New Folder", enabled: true });
  } finally {
    await app.close();
  }
});

test("Undo leaves a Document the User deleted or added another way since, and Redo brings back only what Undo took: each step finds its Documents by id", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const [tides, moons] = await textFiles("Tides", "Moons");
    await pick(window, [tides as string, moons as string]);
    await expect.poll(async () => (await library(window)).length).toBe(2);
    const [moonsFirst, tidesFirst] = await library(window);

    // Moons is deleted by the User, then added again another way: not by this step.
    await (await coreOf(window)).evaluate(
      async (core, id) => core.deleteDocument(id),
      moonsFirst?.id ?? "",
    );
    await (await coreOf(window)).evaluate(
      async (core, path) => core.addDocuments([path]),
      moons as string,
    );
    await expect.poll(async () => (await library(window)).length).toBe(2);
    const moonsAgain = (await library(window)).find((each) => each.name === "Moons");
    expect(moonsAgain?.id).not.toBe(moonsFirst?.id);

    await leaveText(window);
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => library(window)).toEqual([moonsAgain]);

    // Redo brings Tides back with its own id, and never the Moons the User had deleted.
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(() => library(window)).toEqual([moonsAgain, tidesFirst]);
    await expect(window.getByTestId("undo-line")).not.toContainText("Couldn’t do it again");
  } finally {
    await app.close();
  }
});

test("Undo leaves a Document a Linked folder has taken over since: it is no longer only this add's", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    const folder = join(await realpath(sources), "Notes");
    await mkdir(folder, { recursive: true });
    const inside = join(folder, "Inside.txt");
    await writeFile(inside, "Inside notes.\n");
    const [outside] = await textFiles("Outside");
    await pick(window, [inside, outside as string]);
    await expect.poll(async () => (await library(window)).length).toBe(2);
    const before = await library(window);

    await (await coreOf(window)).evaluate(async (core, path) => core.addLinkedFolder(path), folder);
    await expect
      .poll(
        async () =>
          (await (await coreOf(window)).evaluate((core) => core.listDocuments())).filter(
            (each) => each.linkedFolderId !== null,
          ).length,
      )
      .toBe(1);

    await leaveText(window);
    await window.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await library(window)).map((each) => each.name))
      .toEqual(["Inside"]);
    expect((await library(window))[0]?.id).toBe(before.find((each) => each.name === "Inside")?.id);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`open one added file or show just the new batch and keep Undo (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await newMind(window);
      const single = await textFiles("Harbour");
      await pick(window, single);
      const action = window.getByTestId("open-added-documents");
      await expect(action).toContainText(language === "en" ? "Open Harbour" : "打开“Harbour");
      await expect(window.getByTestId("mind-editor")).toBeVisible();
      await capture(window, `added-single-${language}`);
      await action.click();
      await expect(window.getByTestId("viewer")).toContainText("Harbour notes.");
      await capture(window, `added-open-${language}`);
      await pick(window, [...single, ...(await textFiles("Tides", "Moons"))]);
      await expect(action).toHaveText(language === "en" ? "Show added files" : "查看刚添加的文件");
      await action.click();
      await expect(allItems(window)).toHaveCount(2);
      await expect(allItem(window, /Tides/)).toBeVisible();
      await expect(allItem(window, /Moons/)).toBeVisible();
      await capture(window, `added-batch-${language}`);
      await window.getByTestId("all-show-all").click();
      await expect(allItem(window, /Harbour/)).toBeVisible();
      await action.click();
      await window.getByTestId("undo-action").click();
      await expect(window.getByTestId("all-show-all")).toHaveCount(0);
      await expect(allItem(window, /Harbour/)).toBeVisible();
      await expect.poll(async () => (await library(window)).length).toBe(1);
    } finally {
      await app.close();
    }
  });

  // protects=once an add is read its line counts the files that couldn't be, even if the line expired during a slow scan, and shows them in All with what to do (#5038); fails_when=the line says only how many were added, stays gone after a slow scan, or the press shows the others or no reason.
  test(`the line counts the added files that couldn't be read, and shows them (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const broken = join(sources, "Quay plan.pdf");
      await writeFile(broken, "not a PDF at all");
      const mail = join(sources, "Berths.eml");
      await writeFile(mail, "Subject: Berths\n\n146 berths.\n");
      await pick(window, [
        ...(await textFiles("Tides", "Moons")),
        await writeLockedPdf(sources, "Harbour dues.pdf", ["Dues 2026"], "neap"),
        broken,
        mail,
      ]);
      const line = window.getByTestId("undo-line");
      const unread = line.getByTestId("show-added-unread");
      await expect(unread).toHaveText(translate(language, "undo.addedUnread", { count: 2 }), {
        timeout: 30_000,
      });
      await expect(line.getByTestId("undo-message")).toHaveText(
        translate(language, "undo.documentsAdded", { count: 4 }),
      );
      await expect(window.getByTestId("undo-action")).toBeInViewport({ ratio: 1 });
      await capture(window, `added-unread-${language}`);

      await unread.click();
      await expect(allItems(window)).toHaveCount(2);
      const rows = window.getByTestId("all-unread").getByTestId("unread-file");
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toContainText("Harbour dues.pdf");
      await expect(rows.first().getByTestId("unread-file-unlock")).toBeVisible();
      await expect(rows.last()).toContainText(translate(language, "unread.reason.damaged"));
      await capture(window, `added-unread-shown-${language}`);

      await window.getByTestId("all-show-all").click();
      await expect(allItems(window)).toHaveCount(4);
      await expect(rows).toHaveCount(0);
      await window.getByTestId("skipped-files-show").click();
      await expect(window.getByTestId("skipped-file")).toContainText(
        translate(language, "skipped.next.mail"),
      );
      await capture(window, `added-mail-${language}`);
    } finally {
      await app.close();
    }
  });

  test(`Ask uses the added file, then just the new batch (${language})`, async () => {
    const { app, window } = await launchWithOwnAi(dataDir, { home: sources });
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      const single = await textFiles("Harbour times and ferry fares for the summer season");
      await pick(window, single);
      const ask = window.getByTestId("ask-added-documents");
      const undo = window.getByTestId("undo-action");
      await expect(undo).toBeInViewport({ ratio: 1 });
      await expect(ask).toBeInViewport({ ratio: 1 });
      await capture(window, `added-long-${language}`);
      await window.getByTestId("open-added-documents").click();
      await expect(window.getByTestId("viewer")).toContainText("Harbour times");
      await ask.click();
      const chips = window.getByTestId("home-ask-scope-chip");
      await expect(chips).toHaveCount(1);
      await expect(chips).toContainText("Harbour");
      await expect(window.getByTestId("home-ask-input")).toBeFocused();
      await capture(window, `added-ask-${language}`);
      await pick(window, [...single, ...(await textFiles("Tides", "Moons"))]);
      await expect(window.getByTestId("open-added-documents")).toHaveText(
        language === "en" ? "Show added files" : "查看刚添加的文件",
      );
      await ask.click();
      await expect(chips).toHaveCount(2);
      await expect(chips.filter({ hasText: "Harbour" })).toHaveCount(0);
      await expect(window.getByTestId("home-ask-input")).toBeFocused();
    } finally {
      await app.close();
    }
  });

  test(`the added file actions wait while the pointer or keyboard is on them (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await window.clock.install();
      await window.mouse.move(600, 100);
      await pick(window, await textFiles("Ferry schedules"));
      const open = window.getByTestId("open-added-documents");
      const ask = window.getByTestId("ask-added-documents");
      await open.focus();
      await window.keyboard.press("Tab");
      await expect(ask).toBeFocused();
      await window.clock.fastForward("00:30");
      await expect(ask).toBeFocused();
      await pointAt(window, open);
      await window.getByTestId("sidebar-home").focus();
      await window.clock.fastForward("00:30");
      await expect(open).toBeVisible();
      await window.mouse.move(600, 100);
      await window.clock.fastForward("00:11");
      await expect(open).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`Home keeps the question while reading the file and waits for a deleted selection to return (${language})`, async () => {
    const { app, window } = await launchWithOwnAi(dataDir, { home: sources });
    try {
      await setWindowSize(app, window, 900, 560);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await pick(window, await textFiles("Harbour"));
      await window.getByTestId("ask-added-documents").click();
      const input = window.getByTestId("home-ask-input");
      const send = window.getByTestId("home-ask-send");
      const chip = window.getByTestId("home-ask-scope-chip");
      const question = language === "en" ? "When is the last ferry?" : "末班渡轮几点开？";
      await input.fill(question);
      await window.getByTestId("open-added-documents").click();
      await expect(window.getByTestId("viewer")).toContainText("Harbour notes.");
      await window.getByTestId("sidebar-home").click();
      await expect(input).toHaveValue(question);
      await expect(chip).toContainText("Harbour");
      await window.getByTestId("undo-action").click();
      await expect(chip).toHaveAttribute("data-deleted", "");
      await expect(send).toBeDisabled();
      await expect(input).toHaveAccessibleDescription(
        language === "en"
          ? "Restore the deleted items or remove them from this question."
          : "恢复已删除的内容，或从问题中移除。",
      );
      await input.press("Enter");
      await expect(input).toHaveValue(question);
      await capture(window, `ask-removed-${language}`);
      await window.getByTestId("redo-action").click();
      await expect(chip).toContainText("Harbour");
      await expect(input).toHaveAccessibleDescription("");
      await expect(send).toBeEnabled();
      await send.click();
      await expect(window.getByTestId("note-ask-pill-open")).toContainText(question);
      await window.getByTestId("sidebar-home").click();
      await expect(input).toHaveValue("");
      await expect(chip).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test(`the line is at most two lines at the narrowest window (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 900, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await pick(window, await textFiles("Tides", "Moons", "Winds"));
      const line = window.getByTestId("undo-line");
      await expect(line).toContainText(language === "en" ? "Added 3 Documents" : "已添加 3 个文档");
      const lines = await line.evaluate((element) => {
        const style = getComputedStyle(element);
        return element.getBoundingClientRect().height / (Number.parseFloat(style.lineHeight) || 20);
      });
      expect(lines).toBeLessThanOrEqual(2.5);
    } finally {
      await app.close();
    }
  });
}
