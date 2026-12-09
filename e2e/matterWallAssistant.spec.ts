import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openFromAllByKey } from "./all";
import {
  addDocuments,
  askInAssistant,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openFolderInLibrary,
  removeDataFolder,
  saveProvider,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  useLocalChatModel,
} from "./app";

// Belongs in List 2 (#4257): split from e2e/matterWall.spec.ts during #4256 because these cases
// test the old assistant panel's composer scope chip, scope picker, reads line, and wall refusal card.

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

const OUTSIDE = {
  en: {
    a: "Client A",
    b: "Client B",
    other: "Other work",
    note: "Outside note",
    left: "All Documents · 2 Folders left out",
  },
  "zh-CN": {
    a: "客户甲",
    b: "客户乙",
    other: "其他工作",
    note: "外部笔记",
    left: "全部文档 · 已排除 2 个文件夹",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`outside scope leaves a wall visible without letting it into the scope (${language})`, async () => {
    const w = OUTSIDE[language];
    for (const name of [w.a, w.b, w.other]) {
      await writeFile(join(sources, `${name} lease.txt`), "Termination notice: 90 days.\n");
    }
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    // With no model and no AI there is no assistant (#3767).
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 800);
    await addDocuments(
      window,
      [w.a, w.b, w.other].map((name) => join(sources, `${name} lease.txt`)),
    );
    await (await coreOf(window)).evaluate(async (core, names) => {
      const documents = await core.listDocuments();
      const groups = [];
      for (const name of [names.a, names.b, names.other]) {
        const group = await core.createLibraryGroup({ name, description: "" });
        const document = documents.find((each) => each.name.startsWith(name));
        if (document) await core.assignDocumentGroup(document.id, group.id);
        groups.push(group);
      }
      for (const group of groups.slice(0, 2)) {
        await core.updateLibraryGroup(group.id, {
          name: group.name,
          description: group.description,
          keepInside: true,
        });
      }
    }, w);
    await newMind(window, { title: true });
    await nameMind(window, w.note);
    const all = window.getByTestId("composer-scope-all");
    await expect(all).toHaveText(w.left);
    await motionSettled(window);
    for (const width of [900, 1600]) {
      await setWindowSize(app, window, width, 800);
      if (SCREENSHOTS)
        await window.screenshot({
          path: join(SCREENSHOTS, `matter-wall-outside-${language}-${width}.png`),
        });
    }
    await setWindowSize(app, window, 900, 800);
    await all.click();
    // Named, the locked Folder comes first and is chosen: its row offers a Note there.
    await window.keyboard.type(w.a.split(" ")[0] ?? w.a);
    await motionSettled(window);
    const locked = window.getByTestId("scope-choice").filter({ hasText: w.a }).first();
    await expect(locked).toHaveAttribute("data-walled", "true");
    await expect(locked.locator("[aria-disabled='true']")).toHaveCount(1);
    await expect(locked.getByTestId("scope-open-note")).toBeVisible();
    for (const width of [900, 1600]) {
      await setWindowSize(app, window, width, 800);
      await expect(locked.getByTestId("scope-open-note")).toBeVisible();
      await motionSettled(window);
      if (SCREENSHOTS)
        await window.screenshot({
          path: join(SCREENSHOTS, `matter-wall-outside-picker-${language}-${width}.png`),
        });
    }
    await motionSettled(window);
    await locked.getByTestId("scope-open-note").click();
    await expect(window.getByTestId("scope-picker")).toHaveCount(0);
    await expect(window.getByTestId("composer-scope").getByTestId("scope-chip")).toHaveAttribute(
      "data-walled",
      "true",
    );
    await app.close();
  });
}

test("a walled Conversation with no Note open keeps its composer behind the wall", async () => {
  await writeFile(join(sources, "Client A lease.txt"), "Termination notice: 90 days.\n");
  await writeFile(join(sources, "Other lease.txt"), "Termination notice: 60 days.\n");
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 1200, 800);
  await addDocuments(window, [
    join(sources, "Client A lease.txt"),
    join(sources, "Other lease.txt"),
  ]);
  await (await coreOf(window)).evaluate(async (core) => {
    const documents = await core.listDocuments();
    const folder = await core.createLibraryGroup({ name: "Client A", description: "" });
    const own = documents.find((document) => document.name === "Client A lease");
    if (own) await core.assignDocumentGroup(own.id, folder.id);
    await core.updateLibraryGroup(folder.id, {
      name: "Client A",
      description: "",
      keepInside: true,
    });
  });
  await newMind(window, { title: true });
  await nameMind(window, "Client A note");
  await (await coreOf(window)).evaluate(async (core) => {
    const mind = (await core.listMinds()).find((each) => each.title === "Client A note");
    const folder = (await core.getLibrary()).groups.find((each) => each.name === "Client A");
    if (mind && folder) await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });
  });
  await motionSettled(window);
  await askInAssistant(window, "What is the notice?");
  // The Note closes; the Conversation, filed in Client A, stays open in the assistant.
  await window.getByTestId("mind-editor").first().click();
  await window.keyboard.press("ControlOrMeta+w");
  await expect(window.getByTestId("mind-editor")).toHaveCount(0);
  const chip = window.getByTestId("composer-scope").getByTestId("scope-chip");
  await expect(chip).toHaveAttribute("data-walled", "true");
  await expect(chip).toContainText("Client A");
  await expect(window.getByTestId("composer-scope-all")).toHaveCount(0);

  // An outside Note opened on the same Conversation is outside every wall: the open Note decides.
  await newMind(window, { title: true });
  await nameMind(window, "Outside note");
  await expect(window.getByTestId("composer-scope-all")).toHaveText(
    "All Documents · 1 Folder left out",
  );
  await app.close();
});

const REFUSAL = {
  en: {
    folder: "Client A",
    note: "Client A note",
    ask: "Stop keeping this folder's work inside it",
    said: "Whether “Client A” keeps its work inside it is yours to change, not mine: see its ⋯ menu.",
    open: "Open the Folder’s menu",
  },
  "zh-CN": {
    folder: "客户甲",
    note: "客户甲笔记",
    ask: "让本文件夹不再只在本文件夹内工作",
    said: "“客户甲”是否只在本文件夹内工作，由你来改，我不能改：在它的 ⋯ 菜单里。",
    open: "打开文件夹菜单",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`the assistant leaves a Folder's wall to the User, and opens its menu (${language})`, async () => {
    const w = REFUSAL[language];
    await writeFile(join(sources, `${w.folder} lease.txt`), "Termination notice: 90 days.\n");
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 900, 800);
    await addDocuments(window, [join(sources, `${w.folder} lease.txt`)]);
    await (await coreOf(window)).evaluate(async (core, name) => {
      const [document] = await core.listDocuments();
      const folder = await core.createLibraryGroup({ name, description: "" });
      if (document) await core.assignDocumentGroup(document.id, folder.id);
      await core.updateLibraryGroup(folder.id, { name, description: "", keepInside: true });
    }, w.folder);
    await newMind(window, { title: true });
    await nameMind(window, w.note);
    await (await coreOf(window)).evaluate(async (core, names) => {
      const mind = (await core.listMinds()).find((each) => each.title === names.note);
      const folder = (await core.getLibrary()).groups.find((each) => each.name === names.folder);
      if (mind && folder) await core.moveToFolder({ mindIds: [mind.id], folderId: folder.id });
    }, w);
    // The sidebar hidden: the button shows it again.
    await setSidebarShown(window, false);
    const answer = await askInAssistant(window, w.ask);
    // Said once, in the reply: the card under it keeps only its button.
    await expect(answer.getByTestId("assistant-answer-text")).toHaveText(w.said);
    await expect(answer.getByText(w.said)).toHaveCount(1);
    const line = answer.getByTestId("command-yours");
    await expect(line).not.toContainText(w.said);
    await expect(answer.getByTestId("answer-write-note")).toHaveCount(0);
    await motionSettled(window);
    if (SCREENSHOTS)
      await window.screenshot({ path: join(SCREENSHOTS, `wall-refusal-${language}-900.png`) });
    const walled = async () =>
      (await coreOf(window)).evaluate(
        async (core, name) =>
          (await core.getLibrary()).groups.find((each) => each.name === name)?.keepInside,
        w.folder,
      );
    expect(await walled()).toBe(true);
    await expect(line.getByTestId("command-yours-open")).toHaveText(w.open);
    await line.getByTestId("command-yours-open").click();
    // All shows the Folder, its ⋯ open at the switch.
    await expect(window.getByTestId("all-folder-line")).toContainText(w.folder);
    await expect(window.getByTestId("folder.keepInside")).toBeVisible();
    await expect(window.getByTestId("folder.keepInside")).toHaveAttribute("aria-checked", "true");
    await motionSettled(window);
    if (SCREENSHOTS)
      await window.screenshot({ path: join(SCREENSHOTS, `wall-refusal-menu-${language}-900.png`) });
    expect(await walled()).toBe(true);
    await app.close();
  });
}

const KEPT_LINE = {
  en: {
    matterA: "Matter A",
    matterB: "Matter B",
    inner: "Inner",
    emptyNote: "Matter note",
    innerNote: "Inner note",
    looseNote: "Loose note",
    reads: (mind: string, scope: string) => `Reads “${mind}” and “${scope}”`,
    readsAll: (mind: string) => `Reads “${mind}” and All Documents`,
    searches: (scope: string) => `Searches “${scope}”`,
  },
  "zh-CN": {
    matterA: "甲事务",
    matterB: "乙事务",
    inner: "内层",
    emptyNote: "事务笔记",
    innerNote: "内层笔记",
    looseNote: "散页笔记",
    reads: (mind: string, scope: string) => `读“${mind}”和“${scope}”`,
    readsAll: (mind: string) => `读“${mind}”和全部文档`,
    searches: (scope: string) => `搜索“${scope}”`,
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`the line above an empty conversation names the Folder the chat box is kept to, as its chip does (${language})`, async () => {
    const w = KEPT_LINE[language];
    await writeFile(join(sources, `${w.inner} lease.txt`), "Termination notice: 90 days.\n");
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setLanguage(window, language);
    await setWindowSize(app, window, 1200, 800);
    const notes = await (await coreOf(window)).evaluate(
      async (core, input) => {
        const keep = async (name: string) => {
          const folder = await core.createLibraryGroup({ name, description: "" });
          await core.updateLibraryGroup(folder.id, { name, description: "", keepInside: true });
          return folder.id;
        };
        // A kept Folder that holds no Document, and a kept Folder whose inner Folder holds one.
        const emptyKept = await keep(input.matterA);
        const outer = await keep(input.matterB);
        const inner = await core.createLibraryGroup({
          name: input.inner,
          description: "",
          parentId: outer,
        });
        await core.addDocuments([input.path], { groupId: inner.id });
        const inEmpty = await core.createMind({ title: input.emptyNote, folderId: emptyKept });
        const inInner = await core.createMind({ title: input.innerNote, folderId: inner.id });
        const loose = await core.createMind({ title: input.looseNote });
        return { inEmpty: inEmpty.id, inInner: inInner.id, loose: loose.id };
      },
      {
        matterA: w.matterA,
        matterB: w.matterB,
        inner: w.inner,
        emptyNote: w.emptyNote,
        innerNote: w.innerNote,
        looseNote: w.looseNote,
        path: join(sources, `${w.inner} lease.txt`),
      },
    );
    const open = (_folders: string[], mindId: string) => openFromAllByKey(window, `mind:${mindId}`);
    const line = window.getByTestId("assistant-reads");
    const chip = window.getByTestId("composer-scope").getByTestId("scope-chip");

    // A Note in a kept Folder that holds no Document: that Folder, not All Documents.
    await open([w.matterA], notes.inEmpty);
    await expect(chip).toContainText(w.matterA);
    await expect(line).toHaveText(w.reads(w.emptyNote, w.matterA));

    // A Note in a Folder inside a kept Folder: the Folder the chip names, which is the kept one.
    await open([w.matterB, w.inner], notes.inInner);
    await expect(chip).toContainText(w.matterB);
    await expect(chip).not.toContainText(w.inner);
    await expect(line).toHaveText(w.reads(w.innerNote, w.matterB));

    // No Note open, the Library showing a kept Folder.
    await openFolderInLibrary(window, w.matterA);
    await expect(chip).toContainText(w.matterA);
    await expect(line).toHaveText(w.searches(w.matterA));

    // Without a kept Folder the line reads as it did.
    await open([], notes.loose);
    await expect(window.getByTestId("composer-scope-all")).toBeVisible();
    await expect(line).toHaveText(w.readsAll(w.looseNote));
    await app.close();
  });
}
