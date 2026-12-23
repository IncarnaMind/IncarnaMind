import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  addDocuments,
  checkCard,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * Text pasted to be checked, as a new User does it: on a page with nothing open, from an AI's Copy
 * button and from a mail program, to the text going back. INCARNAMIND_SCREENSHOTS saves stills.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const pasted = (name: string) =>
  readFileSync(join(__dirname, "../tests/fixtures/pasted", name), "utf8");

const folders: string[] = [];
const folder = async () => {
  const made = await createDataFolder();
  folders.push(made);
  return made;
};
test.afterEach(async () => {
  for (const each of folders.splice(0)) await removeDataFolder(each);
});

async function still(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Pastes where the keys go, as ⌘V does, without the computer's own clipboard. */
const paste = (window: Page, data: { html?: string; text: string }) =>
  window.evaluate(({ html, text }) => {
    const clipboard = new DataTransfer();
    if (html) clipboard.setData("text/html", html);
    clipboard.setData("text/plain", text);
    (document.activeElement ?? document.body).dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }),
    );
  }, data);

const linesOf = (window: Page) =>
  frontMind(window)
    .locator(".mind-editor > *")
    .evaluateAll((lines) => lines.map((line) => `${line.tagName} ${line.textContent ?? ""}`));

const copiedText = (window: Page) =>
  frontMind(window)
    .getByTestId("mind-editor")
    .evaluate((element) => {
      const data = new DataTransfer();
      element.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return data.getData("text/plain");
    });

const LANGUAGES = [
  {
    language: "en",
    offer: "Or paste text to check it.",
    answer: "chatgpt-button-en.txt",
    title: "H2 Harbour ferry in 2025",
    raw: "## Harbour ferry in 2025",
    none: "no Documents to check against yet",
    list: "- Ferry: 218,600 people\n- Bus: 90,400 people",
    listHtml: "<ul><li><b>Ferry:</b> 218,600 people</li><li>Bus: 90,400 people</li></ul>",
    mail: { text: pasted("mail-plain-en.txt") },
    theirs: "250,000",
    source: "The ferry carried 218,600 passengers in 2025, up 12%.",
    thread: "The email below yours isn’t checked",
    too: "Check it too",
  },
  {
    language: "zh-CN",
    offer: "也可以直接粘贴要核对的文字。",
    answer: "deepseek-button-zh.txt",
    title: "H1 2025年港口渡轮运营情况",
    raw: "# 2025年港口渡轮运营情况",
    none: "还没有可对照的文档",
    list: "- 渡轮：218,600人次\n- 公交：90,400人次",
    listHtml: "<ul><li><b>渡轮：</b>218,600人次</li><li>公交：90,400人次</li></ul>",
    mail: { html: pasted("outlook-draft-zh.html"), text: "x" },
    theirs: "25万",
    source: "2025年渡轮共运送乘客218,600人次，比上一年增长12%。",
    thread: "没有核对下方的往来邮件",
    too: "一并核对",
  },
] as const;

for (const each of LANGUAGES) {
  const { language } = each;
  test(`text pasted with nothing open starts a Note with it, ready to check (${language})`, async () => {
    const { app, window } = await launchApp(await folder());
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1100, 760);
    const page = window.getByTestId("mind-none-open");
    await expect(page.getByTestId("empty-page-paste")).toHaveText(each.offer);
    await still(window, `empty-${language}`);

    await paste(window, { text: pasted(each.answer) });
    await expect.poll(async () => (await linesOf(window))[0]).toBe(each.title);
    expect((await linesOf(window)).join("\n")).not.toMatch(/\*\*|\| ---|^\S+ #/mu);
    await still(window, `markdown-${language}`);

    // One Undo gives back what was on the clipboard; Redo formats it again.
    await window.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await linesOf(window)).join("\n")).toContain(each.raw);
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(async () => (await linesOf(window))[0]).toBe(each.title);

    await expect(noteCheck(window)).toBeEnabled();
    const card = await checkCard(window);
    await expect(card).toContainText(each.none);
    await still(window, `no-sources-${language}`);
    await window.keyboard.press("Escape");

    // A list goes back into a plain-text mail with its bullets, and no empty lines between them.
    await window.keyboard.press("ControlOrMeta+n");
    await expect.poll(() => linesOf(window)).toEqual(["H1 "]);
    await paste(window, { html: each.listHtml, text: "x" });
    await window.keyboard.press("ControlOrMeta+a");
    await expect.poll(() => copiedText(window)).toBe(each.list);
    await app.close();
  });

  test(`the thread below a pasted mail is left out of its check until asked for (${language})`, async () => {
    const [dataDir, sources, bin, home, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    const report = join(sources, "Harbour report.md");
    await writeFile(report, `${each.source}\n`);
    const logFile = join(scenario, "log.txt");
    await writeOwnAiCheckConfig(scenario, {
      logFile,
      truth: [
        {
          match: "218,600",
          verdict: "supported",
          sourceQuote: each.source,
          explanation: "The report says so.",
        },
      ],
    });
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1100, 760);
    await connectOwnAiStandIn(window);
    await addDocuments(window, [report]);
    await setLanguage(window, language);
    await window.keyboard.press("ControlOrMeta+n");
    await expect.poll(() => linesOf(window)).toEqual(["H1 "]);
    await paste(window, each.mail);
    await expect(frontMind(window).getByTestId("mind-editor")).toContainText(each.theirs);

    const card = await checkCard(window);
    const line = card.getByTestId("check-mail-thread");
    await expect(line).toContainText(each.thread);
    const toCheck = async () =>
      Number(await card.getByTestId("health-toCheck").getAttribute("data-count"));
    const own = await toCheck();
    await still(window, `thread-${language}`);
    await window.keyboard.press("Escape");

    await checkNote(window);
    await expect(
      window.locator('[data-testid="claim-mark"][data-check="supported"]'),
    ).not.toHaveCount(0);
    await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking");
    expect(readFileSync(logFile, "utf8")).not.toContain(each.theirs);

    await checkCard(window);
    await still(window, `thread-checked-${language}`);
    await line.getByRole("button", { name: each.too }).click();
    await expect(line).toHaveCount(0);
    await expect.poll(() => readFileSync(logFile, "utf8")).toContain(each.theirs);
    expect(own).toBeGreaterThan(0);
    await app.close();
  });
}
