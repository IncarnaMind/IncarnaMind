import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { briefing, LINES, SITE_HOST, siteAnswer } from "../tests/helpers/linkedBriefing";
import { buildPdf } from "../tests/helpers/pdf";
import { openDocumentFromAll } from "./all";
import {
  capture,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * A draft whose sources are web pages (#5152): its card says how many of the pages it links to are
 * missing, "Add…" shows their addresses before any is asked for, and a sentence's card names its own.
 * The pages are a made-up site's, answered by this test. INCARNAMIND_SCREENSHOTS saves its stills.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const SITE = `http://${SITE_HOST}`;

const WORDS = {
  en: {
    check: "Check",
    file: "Ferry briefing",
    folder: "Ferries",
    missing: (count: number) => `Links to ${count} web pages not in your Documents`,
    needsSignIn: "Not added: the page needs a sign-in",
    couldNot: "Couldn’t fetch: the page needs a sign-in",
    byHand: "Open it in your browser, save it as PDF, and add the file.",
    itsLink: "Its link isn’t in your Documents: kestrelbay.example/members",
  },
  "zh-CN": {
    check: "核对",
    file: "渡轮简报",
    folder: "渡轮",
    missing: (count: number) => `文中链接的 ${count} 个网页不在你的文档中`,
    needsSignIn: "未添加：网页需要登录",
    couldNot: "无法抓取：网页需要登录",
    byHand: "请在浏览器中打开这个网页，另存为 PDF，再添加文件。",
    itsLink: "它链接的网页不在你的文档中：kestrelbay.example/members",
  },
} as const;

let root: string;
let server: Server;
let port: number;
let language: "en" | "zh-CN";
let heard: string[];

test.beforeEach(async () => {
  root = await createDataFolder();
  heard = [];
  const pdf = buildPdf([{ lines: ["The annual report counts 48 trained volunteers."] }]);
  server = createServer((request, response) => {
    const path = request.url ?? "";
    heard.push(path);
    const answer = siteAnswer(language, path, pdf);
    if (answer === "never") return;
    response.writeHead(answer.status, {
      "Content-Type": "text/html; charset=utf-8",
      ...answer.headers,
    });
    response.end(answer.body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await removeDataFolder(join(root, "data"));
  await rm(root, { recursive: true, force: true });
});

async function still(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}-${language}.png`) });
}

for (const lang of ["en", "zh-CN"] as const) {
  test(`a failed web page stays visible beside an invalid address (${lang})`, async () => {
    language = lang;
    const { app, window } = await launchApp(join(root, "data"), { web: port });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, lang);
      await window.getByTestId("plus-menu").click();
      await window.getByTestId("plus-more").click();
      await window.getByTestId("plus-add-web-page").click();
      const dialog = window.getByTestId("add-web-page-dialog");
      const box = dialog.getByTestId("add-web-page-addresses");
      await box.fill(`${SITE}/members\nnot a web address`);
      await dialog.getByTestId("add-web-page-confirm").click();
      await expect(box).toHaveValue("not a web address");
      await expect(dialog.getByTestId("add-web-page-invalid")).toHaveCount(1);
      await expect(dialog.getByTestId("add-web-page-problem")).toContainText(WORDS[lang].couldNot);
      await expect(dialog.getByTestId("add-web-page-try-again")).toBeVisible();
      await capture(window, `add-web-pages-mixed-failure-${lang}`);
    } finally {
      await app.close();
    }
  });

  test(`Add web pages focuses the addresses and keeps invalid lines when it adds the others (${lang})`, async () => {
    language = lang;
    const { app, window } = await launchApp(join(root, "data"), { web: port });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, lang);
      await window.getByTestId("plus-menu").click();
      await window.getByTestId("plus-more").click();
      await window.getByTestId("plus-add-web-page").click();
      const dialog = window.getByTestId("add-web-page-dialog");
      const box = dialog.getByTestId("add-web-page-addresses");
      await expect(box).toBeFocused();
      await box.fill(`${SITE}/cyclists\nnot a web address\nanother invalid address`);
      await dialog.getByTestId("add-web-page-confirm").click();
      await expect(box).toHaveValue("not a web address\nanother invalid address");
      await expect(dialog.getByTestId("add-web-page-invalid")).toHaveCount(2);
      await expect.poll(() => heard.includes("/cyclists")).toBe(true);
      await capture(window, `add-web-pages-invalid-${lang}`);
    } finally {
      await app.close();
    }
  });
}

// protects=a draft full of links says which pages are missing and gets them in with one press, its addresses shown first (ADR-0022), a page that failed keeping its reason, and a sentence's card naming its own missing page, in English and Chinese; fails_when=a site is asked before Add, the count doesn't fall, the reason is lost, or the pages land outside the file's Folder
for (const lang of ["en", "zh-CN"] as const) {
  test(`a briefing with 15 links gets its pages in from its check card (${lang})`, async () => {
    test.setTimeout(180_000);
    language = lang;
    const words = WORDS[lang];
    const bin = join(root, "bin");
    const desk = join(root, "desk");
    for (const each of [bin, desk]) await mkdir(each, { recursive: true });
    const { app, window } = await launchApp(join(root, "data"), {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: bin },
      web: port,
    });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, lang);
      await setWindowSize(app, window, 1440, 900);
      await connectOwnAiStandIn(window);
      await writeOwnAiCheckConfig(bin, {
        truth: [
          ...LINES[lang].map(({ text, path }) =>
            path === "/cyclists"
              ? { match: text, verdict: "supported", sourceQuote: text }
              : { match: text, verdict: "not found" },
          ),
          { match: "http", verdict: "nothing to check" },
          { match: lang === "en" ? "Briefing" : "简报", verdict: "nothing to check" },
          { match: lang === "en" ? "Sources" : "资料来源", verdict: "nothing to check" },
        ],
      });
      const path = join(desk, `${words.file}.docx`);
      await writeFile(path, briefing(lang, SITE));
      await window.evaluate(
        async ([file, folderName]) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await bridge.createLibraryGroup({ name: folderName, description: "" });
          await bridge.addDocuments([file], { groupId: folder.id });
        },
        [path, words.folder] as const,
      );
      await openDocumentFromAll(window, words.file);
      const checkButton = window
        .locator('[data-testid="tab-group"][data-focused]')
        .getByTestId("file-check")
        .getByTestId("note-check");
      await pointAndClick(window, checkButton);

      const card = window.getByTestId("file-check-card");
      const line = card.getByTestId("linked-pages");
      await expect(line).toContainText(words.missing(15), { timeout: 30_000 });
      await still(window, "card");

      await pointAndClick(window, card.getByTestId("linked-pages-add"));
      const dialog = window.getByTestId("add-web-page-dialog");
      const box = dialog.getByTestId("add-web-page-addresses");
      await expect(box).toHaveValue(LINES[lang].map((each) => `${SITE}${each.path}`).join("\n"));
      expect(heard).toEqual([]);

      const chosen = ["/cyclists", "/report.pdf", "/members"];
      await box.fill(chosen.map((each) => `${SITE}${each}`).join("\n"));
      await pointAndClick(window, dialog.getByTestId("add-web-page-confirm"));
      await expect(dialog.getByTestId("add-web-page-by-hand")).toHaveText(words.byHand);
      expect([...new Set(heard)].sort()).toEqual([...chosen].sort());
      await pointAndClick(window, dialog.getByTestId("add-web-page-done"));

      await expect(line).toContainText(words.missing(13));
      await pointAndClick(window, card.getByTestId("linked-pages-add"));
      const failed = dialog.getByTestId("add-web-page-failed-before");
      await expect(failed).toContainText(`${SITE}/members`);
      await expect(failed).toContainText(new RegExp(`${words.needsSignIn}|${words.couldNot}`));
      await still(window, "box");
      await window.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      const inFolder = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const { assignments, groups } = await bridge.getLibrary();
        return (await bridge.listDocuments()).map(
          (each) =>
            groups.find(
              ({ id }) => id === assignments.find((one) => one.documentId === each.id)?.groupId,
            )?.name,
        );
      });
      expect(inFolder).toEqual([words.folder, words.folder, words.folder]);

      // The pages are Documents to check against now, so the card offers that instead of asking for some.
      await expect(card.getByTestId("file-check-problem")).toHaveCount(0);
      await expect(card.getByTestId("file-check-again")).toHaveText(words.check);
      await still(window, "added");
      await pointAndClick(window, card.getByTestId("file-check-again"));
      await pointAndClick(window, window.getByTestId("file-health-look"));
      const claim = window.getByTestId("claim-card");
      const members = LINES[lang].findIndex((each) => each.path === "/members");
      for (let at = 0; at < members; at += 1) {
        await pointAndClick(window, claim.getByTestId("claim-next"));
      }
      await expect(claim.getByTestId("claim-linked-pages")).toContainText(words.itsLink);
      await still(window, "sentence");
      await pointAndClick(window, claim.getByTestId("claim-linked-pages-add"));
      await expect(box).toHaveValue(`${SITE}/members`);
    } finally {
      await app.close();
    }
  });
}
