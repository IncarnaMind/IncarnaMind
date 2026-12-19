import { copyFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import type { MessageKey, MessageParams } from "../src/shared/i18n";
import { translate } from "../src/shared/i18n";
import { installAgent } from "../tests/helpers/agentInstalls";
import {
  acceptPlainTextKeys,
  capture,
  catchCopies,
  checkNote,
  createDataFolder,
  expectExampleInFront,
  frontMind,
  interceptOpenDialog,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  noteCheck,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  urlsOpened,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * The newcomer walk with only the User's own AI (#763's walk, on the path every test has taken
 * since 2026-11-21): a new User with no model, key or sign-in in IncarnaMind, and a Library of 40
 * real-looking files in English and Chinese, connects Claude Code in the first run, adds the files,
 * asks their AI about one of them from IncarnaMind, gets its Note with Citations, asks for a check,
 * sees its marks and opens one Citation at its quote. Claude Code is a stand-in: an MCP client on
 * the app's own connection, and the links that would open it are recorded, not opened.
 */

const SET = join(__dirname, "../tests/fixtures/organize-fresh/files");
const DEAD = "http://127.0.0.1:9";

interface Said {
  /** The sentence as the agent writes it, without its Citation or its full stop. */
  text: string;
  /** Words of the file, word for word, that the sentence cites. */
  quote: string;
  verdict: "supported" | "contradicted";
  explanation: string;
}

interface Walk {
  file: string;
  /** What finds the file in ⌘K. */
  find: string;
  /** Words of the file the viewer shows once it is open. */
  shows: string;
  query: string;
  title: string;
  stop: string;
  said: readonly Said[];
}

const WALKS: Record<"en" | "zh-CN", Walk> = {
  en: {
    file: "f16-2026-09-18 product sync.md",
    find: "product sync",
    shows: "Beta feedback from week 2",
    query: "beta testers onboarding release target",
    title: "What the product sync decided",
    stop: ".",
    said: [
      {
        text: "31 of 40 beta testers are still active",
        quote: "31 of 40 testers are still active.",
        verdict: "supported",
        explanation: "The notes say so.",
      },
      {
        text: "38% of new users quit before creating their first project",
        quote: "38% of new users quit before creating their first project.",
        verdict: "supported",
        explanation: "The funnel Elena showed.",
      },
      {
        text: "The 0.9 release is set for Oct 1",
        quote: "Target is Oct 6.",
        verdict: "contradicted",
        explanation: "The target is Oct 6; Oct 1 is the Windows fix's deadline.",
      },
    ],
  },
  "zh-CN": {
    file: "f35-周会记录.md",
    find: "周会记录",
    shows: "国庆活动复盘",
    query: "国庆 销售额 注册 投放 ROI",
    title: "周会要点",
    stop: "。",
    said: [
      {
        text: "国庆活动期间销售额 86 万，完成目标的 108%",
        quote: "活动期间销售额 86 万，完成目标的 108%",
        verdict: "supported",
        explanation: "周会记录这样写。",
      },
      {
        text: "小程序 2.3 版本上线当天新增注册 412 人",
        quote: "小程序 2.3 版本已于周三上线，当天新增注册 412 人，高于预期（预期 300）",
        verdict: "supported",
        explanation: "上周事项回顾里写的。",
      },
      {
        text: "投放 ROI 达到了计划的 1:3",
        quote: "投放 ROI 为 1:2.7，低于计划的 1:3",
        verdict: "contradicted",
        explanation: "实际是 1:2.7，低于计划。",
      },
    ],
  },
};

/** Words a newcomer must never meet (the glossary's left column, as #763's walk holds them). */
const JARGON = {
  en: /\bIndex(?:ing|ed)?\b|\bembeddings?\b|\bre-?rank(?:ing|ed)?\b|chat model|\bmodel ID\b|\bMCP\b|\bstdio\b|OAuth client|\bOCR\b|\bRevoke\b|\bproviders?\b|local mode|\bPassages?\b/,
  "zh-CN":
    /段落|\b索引\b|嵌入|向量|重排|聊天模型|对话模型|模型 ID|\bMCP\b|\bstdio\b|OAuth|OCR|撤销授权|提供商|服务商|本地模式/i,
};

let dataDir: string;
let home: string;
let sources: string;
let apps: string;
let app: ElectronApplication | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  // Claude Code's command, so the first run finds it on this computer, and its settings file.
  await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
  await writeFile(join(home, ".claude.json"), "{}\n");
});
test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(apps);
  await removeDataFolder(sources);
});

const bridge = (window: Page) => ({
  documents: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    ),
  launchOf: async () =>
    window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [pairing] = (await core.getAgents()).pairings;
      if (!pairing) throw new Error("No agent is connected.");
      return core.getAgentLaunch(pairing.id);
    }),
});

/** Claude Code, the stand-in: a client started as Claude Code starts IncarnaMind's server. */
async function claudeCode(window: Page): Promise<Client> {
  const launch = await bridge(window).launchOf();
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  return agent;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

/** What each link opening Claude Code would have typed there. */
async function typedInClaudeCode(): Promise<string[]> {
  const links = await urlsOpened(app as ElectronApplication);
  return links
    .filter((link) => link.startsWith("claude-cli://"))
    .map((link) => new URL(link).searchParams.get("q") ?? "");
}

/** What the window says, its Note, sidebar and setup included. */
async function shown(window: Page): Promise<string> {
  return (await window.locator("body").innerText()).trim();
}

/** No refusal without a way on, and no word the glossary leaves out, on the screen now. */
async function plainAndWithAWayOn(window: Page, language: "en" | "zh-CN", where: string) {
  const text = await shown(window);
  expect(text, `${where}, ${language}: ${text}`).not.toMatch(JARGON[language]);
  for (const line of await window.locator('[role="alert"]').all()) {
    if (!(await line.isVisible())) continue;
    await expect(line.locator("button, a"), `${where}: ${await line.innerText()}`).not.toHaveCount(
      0,
    );
  }
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a new User with only their own AI and no model goes from the first run to a checked Note of their AI's and a Citation opened at its quote, each step saying what happens, with no model asked for and no jargon; fails_when=a step asks for a model or key, the assistant panel shows, the agent's Note doesn't come up with its Citations, the check's marks don't land, the Citation misses its quote, or a contradicted quote opens with a tick
  test(`a new User with only their own AI walks from the first run to a checked Note and a Citation at its quote (${language})`, async () => {
    test.setTimeout(480_000);
    const walk = WALKS[language];
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const files = (await readdir(SET)).sort();
    for (const name of files) await copyFile(join(SET, name), join(sources, name));
    const paths = files.map((name) => join(sources, name));

    const launched = await launchApp(dataDir, {
      firstRunSetup: true,
      home,
      agentApps: [apps],
      ollama: DEAD,
      decisions: DEAD,
    });
    app = launched.app;
    const { window } = launched;
    await assertNoBuiltInChatModel(window);
    await interceptOpenPath(app);
    await interceptOpenExternal(app);
    await setWindowSize(app, window, 1440, 900);
    // A runner has no keyring; the User's computer usually has one.
    await acceptPlainTextKeys(window);
    await catchCopies(window);
    await setLanguage(window, language);
    const panel = window.getByTestId("setup-panel");
    const atStep = async (step: string) => {
      await expect(panel).toHaveAttribute("data-step", step);
      return panel;
    };
    const assistant = window.getByTestId("assistant");

    // 1. The first run: the User's own AI comes first, found and ticked, and Connect moves on.
    await pointAndClick(window, (await atStep("work")).getByTestId("setup-skip"));
    const ai = await atStep("ai");
    const found = ai.locator('[data-testid="setup-app"][data-value="claude-code"]');
    await expect(found.getByTestId("setup-app-tick")).toBeChecked();
    await plainAndWithAWayOn(window, language, "the Your AI step");
    await pointAndClick(window, ai.getByTestId("setup-connect"));
    const meetingsNext = (await atStep("meetings")).getByTestId("setup-next");
    await expect(meetingsNext).toBeEnabled();
    await pointAndClick(window, meetingsNext);
    await expect(panel).toHaveCount(0);
    await expectExampleInFront(window, "credit");

    // 2. The example: the User adds their files from its line; every one of the 40 is read.
    const addOwn = window.getByTestId("example-line").getByTestId("example-add-own");
    await expect(addOwn).toBeVisible();
    await expect(assistant).toBeHidden();
    await plainAndWithAWayOn(window, language, "the example");
    await interceptOpenDialog(app, paths);
    await pointAndClick(window, addOwn);
    await pointAndClick(window, window.getByTestId("example-add-files"));
    // The example's own Documents are there too, apart from the User's; each of the User's 40 is
    // read, a scan with no text in it as such.
    const stems = new Set(files.map((name) => name.replace(/\.[^.]+$/, "")));
    await expect
      .poll(
        async () => {
          const theirs = (await bridge(window).documents()).filter((each) => stems.has(each.name));
          return theirs.length === files.length &&
            theirs.every((each) => ["ready", "no-text"].includes(each.status))
            ? theirs.filter((each) => each.status === "ready").length
            : null;
        },
        { timeout: 240_000, intervals: [2_000] },
      )
      .toBeGreaterThan(files.length - 6);

    // 3. The User closes the example, opens one file from ⌘K and asks their AI about it with ⌘J,
    // as its viewer's Ask names: no pill floats over the file (#3764). With the example still open,
    // ⌘J asks in the example, as its foot says (#3791).
    await expect(window.getByTestId("note-foot-ask").locator("[data-ask-pill]")).toBeVisible();
    await pointAndClick(
      window,
      window.locator('[role="tab"][aria-selected="true"]').locator("..").getByTestId("tab-close"),
    );
    await expect(window.getByTestId("example-line")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+k");
    await window.keyboard.type(walk.find);
    await pointAndClick(
      window,
      window.getByTestId("palette-item").filter({ hasText: walk.find }).first(),
    );
    const viewer = window.getByTestId("viewer");
    await expect(viewer).toContainText(walk.shows);
    await expect(assistant).toBeHidden();
    await expect(window.locator("[data-ask-pill]")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+j");
    await expect.poll(typedInClaudeCode).toHaveLength(1);
    const [asked = ""] = await typedInClaudeCode();
    expect(asked).toContain(walk.find);
    await expect(window.getByTestId("copied-line")).toHaveText(
      t("agents.ask.opened", { agent: "Claude Code" }),
    );
    await plainAndWithAWayOn(window, language, "the file open, asked");

    const agent = await claudeCode(window);
    try {
      // 4. Claude Code reads the request, cites the file and writes its Note, which comes up in
      // front with a chip for each Citation.
      const request = structured<{ mindId: string | null; title: string; request: string }>(
        await agent.callTool({ name: "read_request", arguments: {} }),
      );
      expect(request.mindId).toBeNull();
      const [document] = (await bridge(window).documents()).filter((each) =>
        each.name.includes(walk.find),
      );
      if (!document) throw new Error(`No Document named like “${walk.find}”.`);
      expect(request.request).toContain(document.id);
      const { passages } = structured<{ passages: { passageId: string; documentId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: walk.query } }),
      );
      const own = passages.filter((each) => each.documentId === document.id);
      expect(own.length).toBeGreaterThan(0);
      const cites: string[] = [];
      for (const said of walk.said) {
        const { citations } = structured<{ citations: { cite: string | null }[] }>(
          await agent.callTool({
            name: "cite",
            arguments: {
              citations: own.map(({ passageId }) => ({ passageId, quote: said.quote })),
            },
          }),
        );
        const cite = citations.find((each) => each.cite !== null)?.cite;
        if (!cite) throw new Error(`No Passage of ${walk.file} holds “${said.quote}”.`);
        cites.push(cite);
      }
      const markdown = walk.said
        .map((said, at) => `${said.text} ${cites[at]}${walk.stop}`)
        .join("\n\n");
      const { mindId } = structured<{ mindId: string }>(
        await agent.callTool({ name: "create_mind", arguments: { title: walk.title, markdown } }),
      );
      const note = frontMind(window);
      await expect(note).toHaveAttribute("data-mind-id", mindId);
      await expect(note.getByTestId("mind-editor")).toContainText(walk.said[0]?.text ?? "");
      await expect(note.getByTestId("citation-chip")).toHaveCount(walk.said.length);
      await expect(assistant).toBeHidden();
      await plainAndWithAWayOn(window, language, "the agent's Note");

      // 5. The User asks for a check with one press on the Note's Check: Claude Code is asked, the
      // button says so until the marks land, and each sentence gets the mark its check gave.
      await checkNote(window);
      await expect
        .poll(typedInClaudeCode)
        .toEqual([asked, t("agents.ask.line.check", { title: `“${walk.title}”` })]);
      const button = noteCheck(window);
      const buttonWords = button.locator(".note-check-words");
      await expect(button).toHaveAttribute("data-state", "said");
      await expect(buttonWords).toHaveText(t("agents.asked.short.asked", { agent: "Claude Code" }));
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await expect(buttonWords).toHaveText(
        t("agents.asked.short.working", { agent: "Claude Code" }),
      );
      const results = given.sentences.map((sentence) => {
        const at = walk.said.findIndex((said) => sentence.text.startsWith(said.text));
        const said = walk.said[at];
        return said
          ? {
              n: sentence.n,
              verdict: said.verdict,
              cites: [cites[at]],
              explanation: said.explanation,
            }
          : { n: sentence.n, verdict: "nothing to check" };
      });
      expect(results.filter((each) => "cites" in each)).toHaveLength(walk.said.length);
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: { mindId, task: given.task, results },
        }),
      );
      await expect(button).toHaveAttribute("data-state", "look");
      const marks = note.getByTestId("claim-mark");
      await expect(marks).toHaveCount(walk.said.length);
      await expect
        .poll(async () => marks.evaluateAll((all) => all.map((each) => each.dataset.check)))
        .toEqual(walk.said.map((said) => said.verdict));
      await plainAndWithAWayOn(window, language, "the checked Note");

      // 6. The same Document, opened from the verdict and from its Citations.
      const first = walk.said[0];
      const last = walk.said.at(-1);
      if (!first || last?.verdict !== "contradicted")
        throw new Error("The walk needs a contradiction.");
      // The check card opens down from the Check button at the Note's top right, over the ends of
      // the Note's first lines (#3677): it closes first.
      if ((await window.getByTestId("check-card").count()) > 0) {
        await window.keyboard.press("Escape");
        await expect(window.getByTestId("check-card")).toHaveCount(0);
      }
      await window.mouse.move(0, 0);
      const highlight = viewer.locator("[data-quote-highlight]");
      const mark = viewer.getByTestId("viewer-quote-mark");
      const conflict = async (via: string) => {
        await expect(highlight).toContainText([last.quote]);
        await capture(window, `conflict-${language}-${via}`);
        await expect(viewer.locator('[data-quote-tone="contradicted"]')).toContainText([
          last.quote,
        ]);
        await expect(mark).toHaveAttribute("data-check", "contradicted");
        const label = language === "en" ? /contradicts the sentence/ : /与原句矛盾/;
        await expect(mark).toHaveAccessibleName(label);
        await expect(mark).toHaveAttribute("title", label);
      };
      await pointAndClick(window, marks.last());
      await pointAndClick(
        window,
        window.getByTestId("claim-card").getByRole("button", { name: last.quote, exact: true }),
      );
      await conflict("card");
      await pointAt(window, note.getByTestId("citation-chip").first());
      const citation = window.getByTestId("citation-card");
      await expect(citation).toBeVisible();
      await pointAndClick(window, citation.getByTestId("citation-open"));
      await expect(highlight.first()).toBeVisible();
      await expect(highlight).toContainText([first.quote]);
      await expect(mark).toHaveAttribute("data-check", "found");
      await expect(assistant).toBeHidden();
      await plainAndWithAWayOn(window, language, "the Citation opened");
      await pointAt(window, note.getByTestId("citation-chip").last());
      await pointAndClick(window, citation.getByTestId("citation-open"));
      await conflict("citation");
      await expect(mark.getByTestId("viewer-quote-mark-number")).toHaveText("1");
    } finally {
      await agent.close();
    }
  });
}
