import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  accountedCommandIds,
  loadCommands,
  renderKeyboardShortcuts,
} from "../../scripts/keyboardShortcuts";
import type { Language } from "../../src/core/language";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type PageId =
  | "check"
  | "data"
  | "quickStart"
  | "connectAi"
  | "troubleshooting"
  | "goesWrong"
  | "newComputer"
  | "shortcuts";

const PAGE_FILES: Readonly<Record<PageId, string>> = {
  check: "how-the-check-works",
  data: "where-your-data-goes",
  quickStart: "quick-start",
  connectAi: "connect-your-ai",
  troubleshooting: "troubleshooting",
  goesWrong: "when-something-goes-wrong",
  newComputer: "new-computer",
  shortcuts: "keyboard-shortcuts",
};

const PAGES: Readonly<Record<PageId, Readonly<Record<Language, string>>>> = {
  check: {
    en: read("docs/how-the-check-works.md"),
    "zh-CN": read("docs/how-the-check-works.zh-CN.md"),
  },
  data: {
    en: read("docs/where-your-data-goes.md"),
    "zh-CN": read("docs/where-your-data-goes.zh-CN.md"),
  },
  quickStart: {
    en: read("docs/quick-start.md"),
    "zh-CN": read("docs/quick-start.zh-CN.md"),
  },
  connectAi: {
    en: read("docs/connect-your-ai.md"),
    "zh-CN": read("docs/connect-your-ai.zh-CN.md"),
  },
  troubleshooting: {
    en: read("docs/troubleshooting.md"),
    "zh-CN": read("docs/troubleshooting.zh-CN.md"),
  },
  goesWrong: {
    en: read("docs/when-something-goes-wrong.md"),
    "zh-CN": read("docs/when-something-goes-wrong.zh-CN.md"),
  },
  newComputer: {
    en: read("docs/new-computer.md"),
    "zh-CN": read("docs/new-computer.zh-CN.md"),
  },
  shortcuts: {
    en: read("docs/keyboard-shortcuts.md"),
    "zh-CN": read("docs/keyboard-shortcuts.zh-CN.md"),
  },
};

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

interface DocQuote {
  readonly page: PageId;
  readonly key: MessageKey;
  /** Sample values for the interface's placeholders, so a page quotes a line as a User sees it. */
  readonly params?: Readonly<Partial<Record<Language, MessageParams>>>;
}

/**
 * Every interface string pages 3 and 4 quote, by its dictionary key (#2051).
 * A string that changes in `src/shared/i18n/` changes what these pages must
 * say, and the test fails until they follow.
 */
const QUOTES: readonly DocQuote[] = [
  {
    page: "check",
    key: "citation.badge.found.on",
    params: { en: { location: "p. 68" }, "zh-CN": { location: "第 68 页" } },
  },
  {
    page: "check",
    key: "citation.badge.notFound.on",
    params: { en: { location: "p. 68" }, "zh-CN": { location: "第 68 页" } },
  },
  { page: "check", key: "citation.badge.cantCheck" },
  { page: "check", key: "citation.badge.pictureNotChecked" },
  { page: "check", key: "citation.badge.checkPage" },
  { page: "check", key: "citation.quotedName" },
  { page: "check", key: "citation.meaning" },
  { page: "check", key: "claim.why.unitsMayDiffer" },
  { page: "check", key: "claim.why.doesntAddUp" },
  { page: "check", key: "checks.head.partly" },
  {
    page: "check",
    key: "agents.ownCheck.checkRestWith",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  { page: "check", key: "unreadPlaces.heading" },
  { page: "check", key: "checks.file.editAsNote" },
  { page: "check", key: "checks.file.exportWord" },
  { page: "check", key: "export.tells.saveWithout" },
  { page: "check", key: "ai.jobs.checks" },
  { page: "check", key: "editor.ai.checkAgainstDocuments" },
  { page: "check", key: "mindCheck.command" },
  { page: "check", key: "claim.state.supported" },
  { page: "check", key: "claim.state.workedOut" },
  { page: "check", key: "claim.state.own-view" },
  { page: "check", key: "claim.state.works-out" },
  { page: "check", key: "claim.opinion" },
  { page: "check", key: "claim.checkAnyway" },
  { page: "check", key: "claim.working.show" },
  { page: "check", key: "claim.state.overstated" },
  { page: "check", key: "claim.state.partly-supported" },
  { page: "check", key: "claim.state.unsupported" },
  { page: "check", key: "claim.state.notFound" },
  { page: "check", key: "claim.state.contradicted" },
  { page: "check", key: "claim.state.not-checked" },
  { page: "check", key: "claim.state.needs-recheck" },
  {
    page: "check",
    key: "claim.unsupported.notFound",
    params: { en: { scope: "Leases" }, "zh-CN": { scope: "Leases" } },
  },
  { page: "check", key: "claim.state.recordCite" },
  { page: "check", key: "claim.checkAgain" },
  { page: "check", key: "claim.limit" },
  { page: "check", key: "checks.smallModel" },
  { page: "check", key: "claim.courtDecision.body" },
  { page: "check", key: "health.unexamined.one" },
  { page: "check", key: "claim.why.differsFromAnalysis" },
  { page: "data", key: "embeddingProviders.localOnly.label" },
  { page: "data", key: "meetings.words.title" },
  { page: "data", key: "ai.jobs.checks" },
  { page: "data", key: "ai.jobs.checkWrites" },
  { page: "data", key: "menu.addToDictionary" },
  { page: "quickStart", key: "setupPage.work.title" },
  { page: "quickStart", key: "setupPage.work.send" },
  { page: "quickStart", key: "setupPage.work.dontSend" },
  { page: "quickStart", key: "setupPage.continue" },
  { page: "quickStart", key: "setupPage.skip" },
  { page: "quickStart", key: "setupPage.ai.title" },
  { page: "quickStart", key: "setupPage.ai.connect" },
  { page: "quickStart", key: "setupPage.ai.install" },
  { page: "quickStart", key: "setupPage.ai.another" },
  { page: "quickStart", key: "providers.setup.later" },
  { page: "quickStart", key: "agents.install.connectYourAi" },
  { page: "quickStart", key: "agents.connect.getApp" },
  { page: "quickStart", key: "settings.title" },
  { page: "quickStart", key: "settings.pages.ai" },
  { page: "quickStart", key: "privacy.tabs.privacy" },
  { page: "quickStart", key: "privacy.tabs.general" },
  { page: "quickStart", key: "settings.about.title" },
  { page: "quickStart", key: "settings.about.version" },
  { page: "quickStart", key: "home.title" },
  { page: "quickStart", key: "sidebar.all" },
  { page: "quickStart", key: "sidebar.plus" },
  { page: "quickStart", key: "sidebar.plus.addDocuments" },
  { page: "quickStart", key: "sidebar.plus.linkFolder" },
  { page: "quickStart", key: "sidebar.newMind" },
  { page: "quickStart", key: "noteAsk.placeholder" },
  { page: "quickStart", key: "noteAsk.starter.documents.summary" },
  { page: "quickStart", key: "noteAsk.send" },
  { page: "quickStart", key: "mindCheck.command" },
  { page: "quickStart", key: "citation.open.page" },
  { page: "quickStart", key: "citation.open.document" },
  { page: "quickStart", key: "claim.addAsCitation" },
  { page: "connectAi", key: "settings.title" },
  { page: "connectAi", key: "settings.pages.ai" },
  { page: "connectAi", key: "setupPage.ai.title" },
  { page: "connectAi", key: "setupPage.ai.connect" },
  { page: "connectAi", key: "agents.programs.foundTitle" },
  {
    page: "connectAi",
    key: "agents.programs.external.title",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "connectAi",
    key: "agents.programs.external.setupButton",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  { page: "connectAi", key: "agents.programs.refresh" },
  { page: "connectAi", key: "agents.settings.connectAnother" },
  { page: "connectAi", key: "agents.customAcp.title" },
  { page: "connectAi", key: "agents.connect.allow" },
  { page: "connectAi", key: "agents.connect.anyway" },
  { page: "connectAi", key: "agents.share.all" },
  { page: "connectAi", key: "agents.share.folders" },
  { page: "connectAi", key: "folder.keepInside" },
  { page: "connectAi", key: "agents.pairing.folders" },
  { page: "connectAi", key: "agents.pairing.disconnect" },
  { page: "connectAi", key: "agents.done.undo" },
  { page: "connectAi", key: "agents.pairing.activity" },
  { page: "connectAi", key: "agents.pairing.repair" },
  { page: "connectAi", key: "agents.settings.disconnectAll" },
  { page: "connectAi", key: "noteAsk.placeholder" },
  { page: "connectAi", key: "noteAsk.modelNone" },
  { page: "connectAi", key: "embeddingProviders.localOnly.label" },
  { page: "troubleshooting", key: "meetings.line.microphoneDenied" },
  { page: "troubleshooting", key: "meetings.line.systemDenied" },
  { page: "troubleshooting", key: "meetings.line.openSettings.mac" },
  { page: "troubleshooting", key: "meetings.line.openSettings.other" },
  { page: "troubleshooting", key: "meetings.guide.where.microphone" },
  { page: "troubleshooting", key: "meetings.guide.where.system" },
  { page: "troubleshooting", key: "meetings.guide.done.system" },
  { page: "troubleshooting", key: "meetings.guide.restart" },
  { page: "troubleshooting", key: "providers.secrets.plainText.title" },
  { page: "troubleshooting", key: "providers.secrets.plainText.body" },
  { page: "troubleshooting", key: "providers.secrets.plainText.accept" },
  { page: "troubleshooting", key: "providers.secrets.unavailable" },
  { page: "troubleshooting", key: "sidebar.all" },
  { page: "troubleshooting", key: "unread.count.one" },
  { page: "troubleshooting", key: "unread.show" },
  { page: "troubleshooting", key: "agents.install.signIn.signedIn" },
  { page: "troubleshooting", key: "skipped.count.one" },
  { page: "troubleshooting", key: "skipped.convert" },
  { page: "troubleshooting", key: "skipped.next.pages" },
  {
    page: "troubleshooting",
    key: "documents.status.failed",
    params: {
      en: { reason: translate("en", "documents.failure.unreadable") },
      "zh-CN": { reason: translate("zh-CN", "documents.failure.unreadable") },
    },
  },
  { page: "troubleshooting", key: "documents.pagesUnread.all" },
  { page: "troubleshooting", key: "unread.reason.passwordPdf" },
  { page: "troubleshooting", key: "documents.unlockAction" },
  { page: "troubleshooting", key: "unread.reason.password" },
  {
    page: "troubleshooting",
    key: "unread.reason.olderOffice",
    params: { en: { extension: ".docx" }, "zh-CN": { extension: ".docx" } },
  },
  {
    page: "troubleshooting",
    key: "unread.reason.format",
    params: { en: { extension: ".pages" }, "zh-CN": { extension: ".pages" } },
  },
  { page: "troubleshooting", key: "unread.reason.scan" },
  { page: "troubleshooting", key: "unread.ocr" },
  { page: "troubleshooting", key: "unread.reason.damaged" },
  { page: "troubleshooting", key: "documents.retryAction" },
  {
    page: "troubleshooting",
    key: "noteAsk.paused.unavailable.one",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "troubleshooting",
    key: "noteAsk.problem.missing",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  { page: "troubleshooting", key: "agents.programs.notFoundDetail" },
  { page: "troubleshooting", key: "agents.programs.notFoundTitle" },
  { page: "troubleshooting", key: "agents.programs.foundTitle" },
  { page: "troubleshooting", key: "settings.title" },
  { page: "troubleshooting", key: "settings.pages.ai" },
  { page: "troubleshooting", key: "agents.programs.installLink" },
  { page: "troubleshooting", key: "agents.programs.refresh" },
  { page: "troubleshooting", key: "agents.settings.connectAnother" },
  { page: "troubleshooting", key: "agents.customAcp.title" },
  { page: "troubleshooting", key: "agents.customAcp.use" },
  {
    page: "troubleshooting",
    key: "noteAsk.problem.signed-out",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "troubleshooting",
    key: "noteAsk.problem.signed-out.custom",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  { page: "troubleshooting", key: "noteAsk.signIn" },
  { page: "troubleshooting", key: "noteAsk.tryAgain" },
  { page: "troubleshooting", key: "privacy.tabs.general" },
  { page: "troubleshooting", key: "settings.about.title" },
  { page: "troubleshooting", key: "settings.about.version" },
  { page: "troubleshooting", key: "update.card.download" },
  { page: "troubleshooting", key: "update.card.restart" },
  { page: "troubleshooting", key: "update.failed.title" },
  { page: "troubleshooting", key: "update.failed.reopen" },
  { page: "troubleshooting", key: "update.failed.download" },
  {
    page: "goesWrong",
    key: "noteAsk.problem.plan-limit",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "goesWrong",
    key: "noteAsk.problem.failed",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "goesWrong",
    key: "noteAsk.problem.offline",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "goesWrong",
    key: "noteAsk.problem.certificate",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "goesWrong",
    key: "agents.ownCheck.problem.no-new-results",
    params: { en: { agent: "Claude Code" }, "zh-CN": { agent: "Claude Code" } },
  },
  {
    page: "goesWrong",
    key: "unsaved.notice",
    params: {
      en: { reason: translate("en", "unsaved.reason.full") },
      "zh-CN": { reason: translate("zh-CN", "unsaved.reason.full") },
    },
  },
  { page: "goesWrong", key: "checkButton.checkAgain" },
  { page: "goesWrong", key: "error.startup.library.startEmpty" },
  { page: "goesWrong", key: "library.damage.restart" },
  { page: "goesWrong", key: "unsaved.saveCopy" },
  { page: "goesWrong", key: "error.startup.title" },
  { page: "goesWrong", key: "feedback.report" },
  { page: "goesWrong", key: "error.startup.relaunch" },
  { page: "goesWrong", key: "error.startup.newer.title" },
  { page: "goesWrong", key: "error.startup.newer.download" },
  { page: "goesWrong", key: "meetings.foot.writeNotes" },
  { page: "goesWrong", key: "meetings.health.label" },
  { page: "goesWrong", key: "menu.sendFeedback" },
  { page: "goesWrong", key: "settings.title" },
  { page: "goesWrong", key: "settings.pages.ai" },
  { page: "goesWrong", key: "unsaved.tryAgain" },
  { page: "newComputer", key: "settings.title" },
  { page: "newComputer", key: "privacy.tabs.general" },
  { page: "newComputer", key: "export.dataFolder.open" },
  { page: "newComputer", key: "linkedFolders.locateAction" },
  { page: "newComputer", key: "sidebar.plus.linkFolder" },
  { page: "newComputer", key: "viewer.file.locate" },
  {
    page: "newComputer",
    key: "linkedFolders.preview.moved.title",
    params: { en: { name: "Contracts" }, "zh-CN": { name: "合同" } },
  },
  { page: "shortcuts", key: "command.palette.open" },
  { page: "shortcuts", key: "settings.title" },
  { page: "shortcuts", key: "settings.pages.meetings" },
];

const rendered = (quote: DocQuote, language: Language): string =>
  translate(language, quote.key, quote.params?.[language]);

const FENCED_CODE = /```[\s\S]*?```/g;
const BACKTICKED = /`([^`\n]+)`/g;

function backticked(text: string): string[] {
  return [...text.replace(FENCED_CODE, "").matchAll(BACKTICKED)].map((match) => match[1] as string);
}

describe("help docs quote the interface", () => {
  test.each(QUOTES)("$page quotes $key in English and Chinese", (quote) => {
    for (const language of ["en", "zh-CN"] as const) {
      expect(
        PAGES[quote.page][language],
        `the ${quote.page} page (${language}) must quote ${quote.key} as “${rendered(quote, language)}”`,
      ).toContain(rendered(quote, language));
    }
  });

  test("the Chinese pages follow the guide's spacing and never say 您", () => {
    for (const page of Object.keys(PAGES) as PageId[]) {
      const stripped = PAGES[page]["zh-CN"].replace(FENCED_CODE, "");
      expect(stripped).not.toContain("您");
      expect(stripped).not.toMatch(/[\p{Script=Han}][A-Za-z0-9]|[A-Za-z0-9][\p{Script=Han}]/u);
    }
  });

  test.each(["en", "zh-CN"] as const)(
    "every backticked phrase is an interface string the test knows (%s)",
    (language) => {
      for (const page of Object.keys(PAGES) as PageId[]) {
        const known = new Set(
          QUOTES.filter((quote) => quote.page === page).map((quote) => rendered(quote, language)),
        );
        for (const phrase of backticked(PAGES[page][language])) {
          expect(known.has(phrase), `${page} (${language}) quotes “${phrase}”`).toBe(true);
        }
      }
    },
  );

  test("the data page links to the privacy page", () => {
    for (const language of ["en", "zh-CN"] as const) {
      expect(PAGES.data[language]).toContain("[privacy.md](privacy.md)");
    }
  });

  test("a release and Troubleshooting say the same about the first opening", () => {
    const release = read(".github/release-intro.md");
    for (const steps of [
      "open it once and click **Done**, not **Move to Trash**. Then open **System Settings › Privacy & Security**, scroll down, click **Open Anyway** there and again in the next warning, and enter your Mac's password.",
      "click **…** beside the file, then **Keep**. Click the arrow on **Delete**, then **Keep anyway**.",
      "click **More info**, then **Run anyway**.",
    ]) {
      expect(release).toContain(steps);
      expect(PAGES.troubleshooting.en).toContain(steps);
      expect(read("README.md")).toContain(steps);
    }
    for (const steps of [
      "先打开一次并点击**完成**，不要点**移到废纸篓**。然后前往**系统设置 › 隐私与安全性**，向下找到**仍要打开**并点击，在接着出现的提示里再点一次**仍要打开**，最后输入这台 Mac 的密码。",
      "点击文件旁的 **…**，选择**保留**，再点击**删除**上的箭头，选择**仍然保留**。",
      "点击**更多信息**，再点击**仍要运行**。",
    ]) {
      expect(release).toContain(steps);
      expect(PAGES.troubleshooting["zh-CN"]).toContain(steps);
      expect(read("README.zh-CN.md")).toContain(steps);
    }
  });

  test("each page links to its other language", () => {
    for (const [page, stem] of Object.entries(PAGE_FILES) as [PageId, string][]) {
      expect(PAGES[page].en).toContain(`[简体中文](${stem}.zh-CN.md)`);
      expect(PAGES[page]["zh-CN"]).toContain(`[English](${stem}.md)`);
    }
  });

  test.each([
    "check",
    "quickStart",
    "connectAi",
    "troubleshooting",
    "goesWrong",
    "newComputer",
    "shortcuts",
  ] as const)("the %s page stays under 850 words", (page) => {
    const words = PAGES[page].en.trim().split(/\s+/).length;
    expect(words, `${page} has ${words} words`).toBeLessThan(850);
  });
});

describe("keyboard shortcuts pages stay in sync with the command list", () => {
  test("docs/keyboard-shortcuts.md and .zh-CN.md match scripts/keyboardShortcuts.ts", async () => {
    const all = await loadCommands();
    expect(
      PAGES.shortcuts.en,
      "docs/keyboard-shortcuts.md is out of date; run `npm run docs:shortcuts`",
    ).toBe(renderKeyboardShortcuts("en", all));
    expect(
      PAGES.shortcuts["zh-CN"],
      "docs/keyboard-shortcuts.zh-CN.md is out of date; run `npm run docs:shortcuts`",
    ).toBe(renderKeyboardShortcuts("zh-CN", all));
  });

  test("every registered command with a shortcut is accounted for, with no stale entries", async () => {
    const all = await loadCommands();
    const withKeys = new Set(
      all
        .filter((command) => command.shortcut !== undefined || command.rowKeys !== undefined)
        .map((command) => command.id),
    );
    const accounted = accountedCommandIds();
    const missing = [...withKeys].filter((id) => !accounted.has(id));
    const stale = [...accounted].filter((id) => !withKeys.has(id));
    expect(missing, "new command shortcuts missing from scripts/keyboardShortcuts.ts").toEqual([]);
    expect(stale, "stale command ids in scripts/keyboardShortcuts.ts").toEqual([]);
  });
});

// What a cloud route is sent with a Meeting's audio is named as the line where the User chooses
// the route names it, with the most that goes (#1031).
describe("the data pages name the words a cloud transcription route is sent", () => {
  test.each([
    {
      language: "en",
      row: "| Meeting transcription |",
      clause:
        "the names and other capitalized words in its Note, calendar event and Folder's Documents",
      most: "at most 40 in all, a name of several words counting as one",
    },
    {
      language: "zh-CN",
      row: "| 会议转写 |",
      clause: "会议笔记、日历事件和该文件夹文档里的名字和首字母大写的词",
      most: "总共最多 40 个，由几个词组成的名字算一个",
    },
  ] as const)(
    "the $language row says what the consent line says",
    ({ language, row, clause, most }) => {
      const line = PAGES.data[language].split("\n").find((each) => each.startsWith(row)) ?? "";
      expect(line).toContain(clause);
      expect(line).toContain(most);
      expect(
        translate(language, "consent.data.meeting-words").toLowerCase().replace(/’/g, "'"),
      ).toContain(clause.toLowerCase());
    },
  );

  // Each place that says a name written during the call is used says, in the same sentence, that
  // a cloud route isn't sent it, and the glossary's cloud list waits for the User's consent (#1031).
  test("a name written during the call is nowhere said to reach a cloud route", () => {
    const privacy = read("docs/privacy.md").split("\n");
    const row = privacy.find((line) => line.includes("(`transcription`)")) ?? "";
    const bullet = privacy.find((line) => line.startsWith("- **Words to know**")) ?? "";
    expect(row).toContain(
      "is used on this computer, for the lines that follow, and isn't added to what the service has",
    );
    expect(bullet).toContain(
      "is used on this computer for the lines that follow, and isn't added to what a cloud route has",
    );
    expect(read("CONTEXT.md")).toContain(
      "A cloud route is sent one once the User has allowed it the words (a route chosen before the words were sent gets only the audio until then)",
    );
  });
});
