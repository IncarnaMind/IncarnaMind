/**
 * A Note's check stands on the headings above each sentence (#3986). The User's own AI (a test
 * client over its real connection) writes a Note of three harbours' sections and hands back its
 * check, every sentence Supported; the User types a word into one heading. The sentences under it,
 * and no other, ask for a new check, the Check control keeps no ✓, and a sentence's card says
 * why. Set INCARNAMIND_SCREENSHOTS to a folder to also save stills.
 */
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { AgentLaunch, CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const SHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

type Lang = "en" | "zh-CN";

const TEXT = {
  en: {
    folder: "Harbours",
    document: "Harbour guide.txt",
    title: "Harbour notes",
    sections: [
      {
        heading: "Larkmoor",
        lines: [
          "The Larkmoor ferry leaves from the north quay.",
          "The Larkmoor fish market opens before the first ferry.",
          "Boats at Larkmoor moor inside the breakwater.",
        ],
      },
      {
        heading: "Pellin",
        lines: [
          "The Pellin ferry leaves from the stone pier.",
          "The Pellin harbour office closes at noon on Sundays.",
          "Visitors at Pellin pay their mooring fee at the office.",
        ],
      },
      {
        heading: "Ostrey",
        lines: [
          "The Ostrey slipway is open to small boats only.",
          "The Ostrey lifeboat station holds open days in summer.",
          "Fuel at Ostrey is sold from the east jetty.",
        ],
      },
    ],
    edited: { heading: "Pellin", typed: " in winter" },
    checked: "Checked",
    checkAgain: "Check again",
    waiting: "3 not checked yet",
    why: "The surrounding context has changed since it was checked.",
  },
  "zh-CN": {
    folder: "港口",
    document: "港口指南.txt",
    title: "港口笔记",
    sections: [
      {
        heading: "云湾港",
        lines: [
          "云湾港的渡轮从北码头出发。",
          "云湾港的鱼市在头班渡轮之前开门。",
          "云湾港的船停在防波堤内侧。",
        ],
      },
      {
        heading: "石屿港",
        lines: [
          "石屿港的渡轮从石砌码头出发。",
          "石屿港的港务办公室周日中午关门。",
          "在石屿港停船的访客到办公室交停泊费。",
        ],
      },
      {
        heading: "松岬港",
        lines: [
          "松岬港的滑道只对小船开放。",
          "松岬港的救生艇站夏天有开放日。",
          "松岬港的燃油在东栈桥出售。",
        ],
      },
    ],
    edited: { heading: "石屿港", typed: "（冬季）" },
    checked: "已核对",
    checkAgain: "重新核对",
    waiting: "3 句未核对",
    why: "核对之后，它周围的上下文改过了。",
  },
} as const;

async function shot(window: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** The guide in its Folder, and Claude Code connected to it. */
async function connected(window: Page, lang: Lang): Promise<AgentLaunch> {
  const T = TEXT[lang];
  const path = join(sources, T.document);
  await writeFile(path, `${T.sections.flatMap((section) => section.lines).join("\n\n")}\n`);
  const launch = await window.evaluate(
    async ([file, folderName]) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name: folderName, description: "" });
      await bridge.addDocuments([file], { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      const agent = await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return agent.launch;
    },
    [path, T.folder] as const,
  );
  await expectReadyDocuments(window, 1);
  return launch;
}

/** Claude Code writes the Note, each sentence citing the guide, and hands back its check: all Supported. */
async function writtenAndChecked(launch: AgentLaunch, lang: Lang): Promise<string> {
  const T = TEXT[lang];
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const cite = async (quote: string) => {
      const found = (await agent.callTool({ name: "search", arguments: { query: quote } }))
        .structuredContent as { passages: { passageId: string }[] };
      const { citations } = (
        await agent.callTool({
          name: "cite",
          arguments: { citations: found.passages.map(({ passageId }) => ({ passageId, quote })) },
        })
      ).structuredContent as { citations: { cite: string | null }[] };
      const token = citations.find((each) => each.cite !== null)?.cite;
      if (!token) throw new Error(`No Passage holds “${quote}”.`);
      return token;
    };
    const cites = new Map<string, string>();
    for (const line of T.sections.flatMap((section) => section.lines))
      cites.set(line, await cite(line));
    const markdown = T.sections
      .map((section) => [`## ${section.heading}`, ...section.lines].join("\n\n"))
      .join("\n\n");
    const { mindId } = (
      await agent.callTool({ name: "create_mind", arguments: { title: T.title, markdown } })
    ).structuredContent as { mindId: string };
    for (;;) {
      const { task, sentences } = (
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } })
      ).structuredContent as { task?: string; sentences?: { n: number; text: string }[] };
      if (!task || !sentences || sentences.length === 0) break;
      const reported = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task,
          results: sentences.map(({ n, text }) => {
            const token = cites.get(text);
            return token
              ? { n, verdict: "supported", cites: [token] }
              : { n, verdict: "nothing to check" };
          }),
        },
      });
      expect(reported.isError ?? false, JSON.stringify(reported.content)).toBe(false);
    }
    return mindId;
  } finally {
    await agent.close();
  }
}

for (const lang of ["en", "zh-CN"] as const) {
  // protects=a word typed into one heading asks a new check of the sentences under it and no other, on their marks and on the Check control, and a sentence's card says what changed (#3986), in English and Chinese; fails_when=a sentence under the edited heading keeps its Supported, a sentence under another heading is asked again, or the Check control keeps its ✓
  test(`a heading edited asks a new check of the sentences under it (${lang})`, async () => {
    test.setTimeout(180_000);
    const T = TEXT[lang];
    const { app, window } = await launchApp(dataDir, { home });
    await acceptPlainTextKeys(window);
    try {
      await dismissChatSetup(window);
      await setLanguage(window, lang);
      await setWindowSize(app, window, 1440, 900);
      const mindId = await writtenAndChecked(await connected(window, lang), lang);
      await pointAndClick(
        window,
        window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`),
      );
      const note = frontMind(window);
      await expect(note).toHaveAttribute("data-mind-id", mindId);
      const recheck = note.locator('[data-testid="claim-mark"][data-check="needs-recheck"]');
      const control = noteCheck(window);
      await expect(control.locator(".note-check-words")).toHaveText(T.checked);
      await expect(control).toHaveAttribute("data-state", "checked");
      await expect(control).toHaveAttribute("data-tone", "success");
      await expect(recheck).toHaveCount(0);

      const heading = note.locator(".ProseMirror h2").filter({ hasText: T.edited.heading });
      await pointAndClick(window, heading);
      await window.keyboard.press("End");
      await window.keyboard.type(T.edited.typed, { delay: 30 });

      await expect(recheck).toHaveCount(3);
      // Each mark stands beside a sentence under the edited heading, above the next heading.
      const headings = note.locator(".ProseMirror h2");
      const at = T.sections.findIndex((section) => section.heading === T.edited.heading);
      const from = (await headings.nth(at).boundingBox())?.y ?? Number.NaN;
      const to = (await headings.nth(at + 1).boundingBox())?.y ?? Number.NaN;
      for (const mark of await recheck.all()) {
        const y = (await mark.boundingBox())?.y ?? Number.NaN;
        expect(y).toBeGreaterThan(from);
        expect(y).toBeLessThan(to);
      }
      await expect(control).toHaveAttribute("data-state", "check");
      await expect(control).toHaveAttribute("data-outdated", "");
      await expect(control.locator(".note-check-words")).toHaveText(T.checkAgain);
      await expect(control).toHaveAttribute("data-tone", "neutral");
      await expect(control).toHaveAttribute("title", T.waiting);
      await window.mouse.move(10, 10);
      await shot(window, `heading-edited-${lang}`);

      await pointAndClick(window, recheck.first());
      const card = window.getByTestId("claim-card").filter({ visible: true });
      await expect(card).toContainText(T.why);
      await shot(window, `heading-edited-card-${lang}`);
    } finally {
      await app.close();
    }
  });
}
