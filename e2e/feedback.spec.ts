import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import {
  createDataFolder,
  dismissChatSetup,
  interceptOpenExternal,
  interceptSaveDialog,
  interceptShowItemInFolder,
  launchApp,
  motionSettled,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  urlsOpened,
} from "./app";

const { version } = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")) as {
  version: string;
};

const os =
  process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" : "linux";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("Send feedback opens the feedback form with the app version and system, keeps the public GitHub page as a link, and the app makes no network request (#123)", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await interceptOpenExternal(app);
  const requests: string[] = [];
  window.on("request", (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });

  // The Help menu has it, and so does ⌘K.
  const item = await app.evaluate(({ Menu }) => {
    const help = Menu.getApplicationMenu()?.items.find((each) => each.role === "help");
    return help?.submenu?.items.filter((each) => each.visible).map((each) => each.label) ?? [];
  });
  expect(item).toEqual(["Send feedback…"]);
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("Send feedback");
  await window.keyboard.press("Enter");
  const dialog = window.getByTestId("feedback-dialog");
  await expect(dialog).toBeVisible();

  await expect(dialog).toContainText(`version (${version})`);
  await expect(dialog).toContainText("GitHub, which is public");
  await dialog.getByTestId("feedback-open").click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => urlsOpened(app))
    .toEqual([`https://tally.so/r/bZVZjo?version=${version}&os=${os}`]);
  expect(requests).toEqual([]);
  await app.close();
});

test("the feedback dialog speaks Chinese when the interface does", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await setLanguage(window, "zh-CN");
  await window.keyboard.press("ControlOrMeta+k");
  await window.keyboard.type("发送反馈");
  await window.keyboard.press("Enter");
  const dialog = window.getByTestId("feedback-dialog");
  await expect(dialog).toContainText("公开");
  await expect(dialog.getByTestId("feedback-open")).toHaveText("打开表单");
  await interceptOpenExternal(app);
  await dialog.getByTestId("feedback-open").click();
  await expect
    .poll(() => urlsOpened(app))
    .toEqual([`https://tally.so/r/M1K1EX?version=${version}&os=${os}`]);
  await app.close();
});

// protects=the dialog's own link opens the public page for a bug, and Cancel closes it with nothing opened; fails_when=the link opens nothing or another page, or Cancel opens the form.
test("the link for a bug opens the public page, and Cancel closes the dialog", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await interceptOpenExternal(app);
  const dialog = window.getByTestId("feedback-dialog");
  for (const [index, language] of (["en", "zh-CN"] as const).entries()) {
    await setLanguage(window, language);
    await runCommand(window, "help.feedback", translate(language, "menu.sendFeedback"));
    await pointAndClick(
      window,
      dialog.getByRole("link", { name: translate(language, "feedback.bug.link") }),
    );
    await expect
      .poll(() => urlsOpened(app))
      .toEqual(
        Array(index + 1).fill("https://github.com/IncarnaMind/IncarnaMind/issues/new/choose"),
      );
    await expect(dialog).toBeVisible();
    await pointAndClick(
      window,
      dialog.getByRole("button", { name: translate(language, "feedback.cancel") }),
    );
    await expect(dialog).toBeHidden();
    expect(await urlsOpened(app)).toHaveLength(index + 1);
  }
  await app.close();
});

// protects=a tester who can't read a log gets us what happened: one file, where they chose, shown to them first, that says what the app did and holds none of their text or file names; fails_when=the report isn't written or shown, says nothing of the run, gives away what got into the log, or anything is sent
for (const language of ["en", "zh-CN"] as const) {
  test(`Send feedback saves a problem report that says what the app did, never the User's text or file names (${language})`, async () => {
    const at = new Date().toISOString();
    await mkdir(join(dataDir, "logs"));
    // As a version that cleaned less might have left it.
    await writeFile(
      join(dataDir, "logs", "incarnamind.log"),
      [
        `${at} WARN  document.failed kind=docx reason="We will buy Northwind in March" message="C:\\\\Users\\\\张伟\\\\桌面\\\\尽调报告.docx"`,
        `${at} ERROR console.error message="打不开 星河医疗 报价.docx" error="Error [ENOENT]: Acme offer.docx"`,
        "",
      ].join("\n"),
    );
    const saved = join(dataDir, "report.txt");
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await interceptOpenExternal(app);
      await interceptSaveDialog(app, saved);
      await interceptShowItemInFolder(app);
      const requests: string[] = [];
      window.on("request", (request) => {
        if (/^https?:/.test(request.url())) requests.push(request.url());
      });
      await window.keyboard.press("ControlOrMeta+k");
      await window.keyboard.type(language === "en" ? "Send feedback" : "发送反馈");
      await window.keyboard.press("Enter");
      const dialog = window.getByTestId("feedback-dialog");
      const report = dialog.getByTestId("feedback-report");
      await expect(report).toHaveText(
        language === "en" ? "Save a problem report…" : "保存问题报告…",
      );
      await motionSettled(window);
      await test.info().attach(`send-feedback-${language}`, {
        body: await window.screenshot(),
        contentType: "image/png",
      });
      await report.click();
      await expect.poll(() => pathsShown(app)).toEqual([saved]);
      // The form is next, so the dialog stays.
      await expect(dialog.getByTestId("feedback-open")).toBeVisible();

      const text = await readFile(saved, "utf8");
      await test.info().attach(`report-${language}`, { body: text, contentType: "text/plain" });
      expect(text).toContain(`IncarnaMind${language === "en" ? ": " : "："}${version}`);
      expect(text).toContain("document.failed kind=docx");
      expect(text).toContain("Error [ENOENT]");
      expect(text).toMatch(/INFO {2}app\.start version=/);
      expect(text).toMatch(/INFO {2}app\.computer freeDiskMb=\d+/);
      expect(text).toContain("app.startup.coreReady");
      expect(text).not.toMatch(/Northwind|March|Users|Acme|offer|张伟|桌面|尽调|星河|报价/);
      expect(text).not.toContain(dataDir);
      expect(requests).toEqual([]);
      expect(await urlsOpened(app)).toEqual([]);
    } finally {
      await app.close();
    }
  });
}
