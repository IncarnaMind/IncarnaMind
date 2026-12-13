import { expect, test } from "@playwright/test";
import {
  addToNote,
  askInAssistant,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMindName,
  launchApp,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useLocalChatModel,
  useOutputLocation,
} from "./app";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let dataDir: string;
let saved: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  saved = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(saved);
});

const FROM_QUESTION = [
  {
    language: "en",
    width: 1440,
    question:
      "How many days of paid holiday does a full-time employee get in a year, and how much notice after probation?",
    name: "This is a scripted Answer to: How many days of paid holiday",
  },
  {
    language: "en",
    width: 1100,
    question:
      "How many days of paid holiday does a full-time employee get in a year, and how much notice after probation?",
    name: "This is a scripted Answer to: How many days of paid holiday",
  },
  {
    language: "zh-CN",
    width: 1440,
    question:
      "员工每年享有多少天带薪年假，试用期结束后需要提前多久通知公司解除劳动合同，以及需要支付哪些补偿，还有哪些情形下公司可以不提前通知直接解除合同？",
    name: "This is a scripted Answer to: 员工每年享有多少天带薪年假",
  },
  {
    language: "zh-CN",
    width: 1100,
    question:
      "员工每年享有多少天带薪年假，试用期结束后需要提前多久通知公司解除劳动合同，以及需要支付哪些补偿，还有哪些情形下公司可以不提前通知直接解除合同？",
    name: "This is a scripted Answer to: 员工每年享有多少天带薪年假",
  },
] as const;

for (const { language, width, question, name } of FROM_QUESTION) {
  test(`Add to note into an empty Mind names it by the Note's first line, never the Question; the tab shows it on one line with the whole name in its tooltip, and the exported file takes the Note's name (${language}, ${width}px)`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await useOutputLocation(window, saved);
    await setLanguage(window, language);
    await setWindowSize(app, window, width, 700);
    await newMind(window);
    const tabName = frontMindName(window);
    await expect(tabName).toHaveText(language === "en" ? "Untitled" : "未命名");

    const answer = await askInAssistant(window, question);
    await addToNote(window, answer);
    const editor = window.getByTestId("mind-editor");
    const answerText = (await editor.locator(":scope > p").first().innerText()).trim();
    expect(answerText).not.toBe("");

    // The Mind's name is the first line of what went in, cut cleanly, not the Question (#1174), and not typed.
    // The line cuts it in the middle, its tooltip has the whole name.
    const added = answer.getByTestId("answer-added");
    const status = added.locator('[role="status"]');
    const characters = [...name];
    await expect(added).toContainText(characters.slice(0, 4).join(""));
    await expect(added).toContainText(characters.slice(-4).join(""));
    await expect(added).not.toContainText(name);
    await expect(status).toHaveAttribute("title", new RegExp(escaped(name)));
    // However long the name, the line keeps its words and its Undo on one row.
    const [words, undo] = await Promise.all([
      status.boundingBox(),
      added.getByTestId("answer-added-undo").boundingBox(),
    ]);
    expect(Math.abs((undo?.y ?? 0) - (words?.y ?? 100))).toBeLessThan(8);
    // Not typed: Rename's field would be empty.
    const typed = await (await coreOf(window)).evaluate(
      async (core) => (await core.listMinds())[0]?.title,
    );
    expect(typed).toBe("");

    // The tab shows the name on one line, and the whole name in its tooltip.
    await expect(tabName).toHaveText(name);
    await expect(window.locator('[data-testid="mind-tab"][aria-selected="true"]')).toHaveAttribute(
      "title",
      name,
    );
    const oneLine = await tabName.evaluate((element) => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      return element.getBoundingClientRect().height <= lineHeight * 1.5;
    });
    expect(oneLine).toBe(true);

    // The file takes the Note's own name, as its tab shows it, with a file name's characters only (#2418).
    await exportFromMenu(window);
    const done = window.getByTestId("export-result").getByTestId("export-done");
    await expect(done).toContainText(".docx", { timeout: 30_000 });
    // A file name can't hold ":", so it goes with the space the name already has.
    expect(await done.getAttribute("title")).toContain(`${name.replaceAll(": ", " ")}.docx`);
    await app.close();
  });
}
