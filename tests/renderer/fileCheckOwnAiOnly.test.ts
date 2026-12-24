/**
 * A spreadsheet's, a Word file's or a Canvas's Check when the User's only AI is one that checks only
 * in a Note's conversation, Antigravity ticked in Settings (#4371, #4343): the window's press goes to
 * the core itself, nothing is asked or run, and the card names that AI and the programs that check
 * files, in English and Chinese. With no AI ticked or connected it says Checking needs your AI.
 */
import { join } from "node:path";
import { DOMParser } from "linkedom";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import type {
  AgentPairing,
  CanvasPageText,
  CheckItem,
  CheckItemStart,
  OwnAiCheckProblem,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkEvery, makeRunner } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { docxOf, xlsxOf } from "../helpers/office";
import { runner } from "../helpers/ownRunShared";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

/** The window's bridge, each call answered by the core of the test that runs. */
let current: Core | null = null;
const asked: string[] = [];
const ASKING = new Set(["askAgent", "askInNote", "checkWithOwnAi", "askInConversation"]);
const bridge = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (typeof name !== "string" || name === "then") return undefined;
      if (name === "on") return () => () => undefined;
      return (...args: unknown[]) => {
        if (ASKING.has(name)) asked.push(name);
        const method = current ? Reflect.get(current, name) : undefined;
        return typeof method === "function"
          ? Reflect.apply(method, current, args)
          : Promise.resolve(undefined);
      };
    },
  },
);
Object.assign(view, { incarnamind: bridge, incarnamindFiles: bridge });
const globals: Record<string, unknown> = {
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  Element: view.Element,
  Event: view.Event,
  Node: view.Node,
  MutationObserver: view.MutationObserver,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame: () => undefined,
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", { userAgent: "node", clipboard: { writeText: async () => undefined } });

const { itemKey, pressCheck, useItemChecks } = await import("../../src/renderer/src/itemCheck");
const { fileCheckProblem, itemCheckButtonView } = await import(
  "../../src/renderer/src/viewer/fileCheckProblem"
);

const FERRY = "The 07:40 crossing leaves from Pier 2.";
const OFFICE = "The harbour office opens at 08:00 on weekdays.";
const HARBOUR = ["# Harbour", "", FERRY, "", OFFICE].join("\n");
const PAGE: CanvasPageText = {
  lines: [
    { text: "Harbour report", heading: true },
    { text: FERRY, heading: false },
  ],
  charts: 0,
};

/**
 * A core with no model, a Folder of the Harbour file, a spreadsheet, a Word file and a Canvas, and
 * Antigravity the only program on this computer; ticked in Settings when `ticked`.
 */
async function harbourCore(ticked: boolean) {
  const run = makeRunner(checkEvery, { installed: (client) => client === "antigravity" });
  const canvasFiles = createCanvasFiles(join(await createTempDataFolder(), "Canvases"));
  const { core } = await startAgentsCore(
    checkingModel({}),
    { ownAi: run.adapter, canvasFiles },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [, sheet, word] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", HARBOUR),
    await writeSourceFile(
      sources,
      "Crossings.xlsx",
      xlsxOf([{ name: "Crossings", rows: [["Crossing"], [FERRY]] }]),
    ),
    await writeSourceFile(sources, "Office hours.docx", docxOf([{ text: OFFICE }])),
  ]);
  if (!sheet || !word) throw new Error("The files were not added.");
  const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
  for (const each of await core.listDocuments()) await core.assignDocumentGroup(each.id, bay.id);
  // Only an agent connected from outside publishes a Canvas; it goes before the Check is pressed.
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [bay.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const published = await agent.callTool({
    name: "publish_canvas",
    arguments: { title: "Harbour report", html: `<p>${FERRY}</p>`, folderId: bay.id },
  });
  const canvasId = (published as { structuredContent?: { canvasId?: string } }).structuredContent
    ?.canvasId;
  if (!canvasId) throw new Error(resultText(published));
  await core.disconnectAgent(pairing.id);
  if (ticked) await core.setOwnAiProgram("antigravity", true);
  current = core;
  asked.length = 0;
  const items: [string, CheckItem][] = [
    ["spreadsheet", { kind: "file", documentId: sheet.id }],
    ["Word file", { kind: "file", documentId: word.id }],
    ["Canvas", { kind: "canvas", canvasId, version: 1 }],
  ];
  return { core, run, items };
}

const pageOf = (item: CheckItem) => (item.kind === "canvas" ? PAGE : undefined);

/** What the card under the button says, and the button, once Check is pressed in the window. */
async function pressedInWindow(item: CheckItem) {
  await pressCheck(item, undefined, pageOf(item));
  const outcome = useItemChecks.getState().outcomes[itemKey(item)];
  if (!outcome) throw new Error("The press left the card empty.");
  return (language: Language) => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const button = itemCheckButtonView(
      {
        state: null,
        wholeCheck: false,
        hasCheckDoc: false,
        referenceCount: 0,
        running: null,
        asked: null,
        outcome,
        appRunning: false,
      },
      t,
      language,
    );
    return { card: fileCheckProblem(outcome, t, language), button: button.kind };
  };
}

describe("a file's Check with only a conversation program ticked (#4371)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=#4371: with only Antigravity ticked, a spreadsheet's and a Canvas's Check say Antigravity can't check files and name the programs that can, and a Word file's offers to check it as a Note, in English and Chinese, asking and running nothing; fails_when=the card says Checking needs your AI though an AI is ticked, a request is sent or run, or the programs that can aren't named
  test("names Antigravity and the programs that check files, for a spreadsheet and a Canvas, and offers a Word file as a Note", async () => {
    const { core, run, items } = await harbourCore(true);
    for (const [what, item] of items) {
      expect(
        await core.checkItem({ item, ...(pageOf(item) && { page: pageOf(item) }) }),
        what,
      ).toMatchObject({
        kind: "ask",
        conversationOnly: {
          agent: "Antigravity",
          can: ["Claude Code", "ChatGPT", "OpenCode", "Qwen Code"],
          installed: false,
        },
      });
      const shown = await pressedInWindow(item);
      if (what === "Word file") {
        expect(shown("en"), what).toEqual({
          card: { words: "Antigravity checks this file in a note made from it.", next: "as-note" },
          button: "check",
        });
        expect(shown("zh-CN"), what).toEqual({
          card: { words: "把这个文件的内容放进笔记，再由 Antigravity 核对。", next: "as-note" },
          button: "check",
        });
        continue;
      }
      expect(shown("en"), what).toEqual({
        card: {
          words:
            "Antigravity can’t check files. Install Claude Code, ChatGPT, OpenCode, or Qwen Code to check them.",
          next: "settings",
        },
        button: "check",
      });
      expect(shown("zh-CN"), what).toEqual({
        card: {
          words:
            "Antigravity 无法核对文件。安装 Claude Code、ChatGPT、OpenCode 或 Qwen Code 后即可核对。",
          next: "settings",
        },
        button: "check",
      });
    }
    expect(asked).toEqual([]);
    expect(run.runs).toEqual([]);
  }, 90_000);

  // protects=#4371: with no AI ticked or connected, the same files' Check still says Checking needs your AI and leads to connecting one; fails_when=it names Antigravity, or says anything else
  test("says Checking needs your AI with nothing ticked or connected", async () => {
    const { run, items } = await harbourCore(false);
    for (const [what, item] of items) {
      const shown = await pressedInWindow(item);
      expect(shown("en"), what).toEqual({
        card: { words: "Checking needs your AI", next: "connect" },
        button: "check",
      });
      expect(shown("zh-CN"), what).toEqual({
        card: { words: "核对需要连接你的 AI", next: "connect" },
        button: "check",
      });
    }
    expect(asked).toEqual([]);
    expect(run.runs).toEqual([]);
  }, 90_000);
});

describe("a file with nothing to check it against, on the User's own AI (#4244)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Word file whose Folder holds only a copy of it, checked on the User's own Claude Code, keeps the Check pill and says in its card that Folder has nothing to check it against, offering Add Documents into that Folder, walled or not, with a Document outside it or not, in English and Chinese, and nothing is run; fails_when=the press shows "Check failed", the card adds to the Library where the next Check won't look, or the AI is started
  test.each([
    ["an open Folder", false],
    ["a walled Folder with a Document outside it", true],
  ])(
    "in %s, says so in the card and keeps the Check pill",
    async (_, walled) => {
      const own = runner(async () => ({ kind: "finished", reply: "" }));
      const { core } = await startAgentsCore(
        checkingModel({}),
        { ownAi: own.adapter },
        { modelSetUp: false },
      );
      const sources = await createSourceFolder();
      const report = docxOf([{ text: OFFICE }]);
      const [word, copy, outside] = await addAndProcess(core, [
        await writeSourceFile(sources, "Office hours.docx", report),
        await writeSourceFile(sources, "Office hours (2).docx", report),
        ...(walled ? [await writeSourceFile(sources, "Harbour log.md", OFFICE)] : []),
      ]);
      if (!word || !copy) throw new Error("The Word files were not added.");
      const bay = await core.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      for (const each of [word, copy]) await core.assignDocumentGroup(each.id, bay.id);
      if (walled) {
        expect(outside).toBeDefined();
        await core.updateLibraryGroup(bay.id, {
          name: bay.name,
          description: "",
          keepInside: true,
        });
      }
      await core.setAgentsEnabled(true);
      await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [bay.id] });
      current = core;
      const shown = await pressedInWindow({ kind: "file", documentId: word.id });
      expect(shown("en")).toEqual({
        card: {
          words: "Nothing to check against: add Documents to this Folder.",
          next: "add-documents",
          folderId: bay.id,
        },
        button: "check",
      });
      expect(shown("zh-CN")).toEqual({
        card: {
          words: "没有可核对的文档：请在这个文件夹中添加文档。",
          next: "add-documents",
          folderId: bay.id,
        },
        button: "check",
      });
      expect(own.runs).toEqual([]);
    },
    90_000,
  );
});

describe("a file's Check the User's own AI refuses before it runs (#4244)", () => {
  const claude: AgentPairing = {
    id: "pairing-claude",
    name: "Claude Code",
    folderIds: [],
    client: "claude-code",
    propose: false,
    lastUsedAt: null,
    createdAt: "2026-12-17T09:00:00.000Z",
  };
  const item: CheckItem = { kind: "file", documentId: "doc-report", contentHash: "hash-report" };
  /** The window's press, the core answering that Claude Code refused with `problem`. */
  const refusedWith = (problem: OwnAiCheckProblem, more: { unsearchable?: "unreadable" } = {}) => {
    const start: CheckItemStart = {
      kind: "own-ai",
      targetId: "file:check-report",
      start: {
        kind: "problem",
        pairing: claude,
        problem,
        ...(problem === "too-old" && { versions: { found: "1.0.0", lowest: "2.1.0" } }),
        ...more,
      },
    };
    current = { checkItem: async () => start, readCheckDoc: async () => null } as unknown as Core;
    return pressedInWindow(item);
  };

  // protects=each answer the User's own AI gives before it runs on a file keeps the Check pill, or says Check failed where its program can't start (#4995), and opens the card with what the User can do, in the built-in check's sentence where it has one, in English and Chinese, never calling the file a note; fails_when=another refusal shows Check failed, a program that can't start doesn't, the card is empty, or says "note"
  test.each([
    [
      "no-documents",
      "Nothing to check against: add Documents first.",
      "没有可核对的文档：请先添加文档。",
      "add-documents",
    ],
    [
      "reading",
      "Nothing to check against yet: the Documents are still being read.",
      "还没有可核对的文档：文档仍在读取中。",
      "again",
    ],
    ["missing", "Claude Code isn’t installed on this computer.", null, "again"],
    ["signed-out", "Claude Code isn’t signed in on this computer.", null, "again"],
    [
      "too-old",
      "Claude Code 1.0.0 is too old: update to 2.1.0 or later, then Check again.",
      null,
      "again",
    ],
    ["settings-unreadable", null, null, "again"],
    ["settings-invalid", null, null, "again"],
    ["bad-config", null, null, "again"],
    ["unreachable", null, null, "again"],
    ["no-answer", null, null, "again"],
    [
      "check-unsupported",
      "This version of Claude Code can’t run background checks. Ask it in Claude Code instead.",
      null,
      "again",
    ],
    [
      "managed-settings",
      "Settings here keep Claude Code from background checks. Ask it in Claude Code instead.",
      null,
      "again",
    ],
  ] as const)(
    "%s says so in the card, on the pill it belongs to",
    async (problem, en, zh, next) => {
      const shown = await refusedWith(problem);
      const cantStart = ["missing", "signed-out", "too-old"].includes(problem);
      for (const [language, words] of [
        ["en", en],
        ["zh-CN", zh],
      ] as const) {
        const { card, button } = shown(language);
        expect(button, language).toBe(cantStart ? "failed" : "check");
        expect(card?.next, language).toBe(next);
        if (words) expect(card?.words, language).toBe(words);
        expect(card?.words, language).not.toMatch(/\bnotes?\b|笔记|\{/i);
      }
    },
  );

  // protects=Documents the User's own AI found but couldn't read are named so, with Try again, in the built-in check's words, not "add Documents"; fails_when=the card tells the User to add Documents they already have
  test("Documents that couldn't be read say so, with Try again", async () => {
    const shown = await refusedWith("no-documents", { unsearchable: "unreadable" });
    expect(shown("en")).toEqual({
      card: { words: "Nothing to check against: the Documents couldn’t be read.", next: "again" },
      button: "check",
    });
    expect(shown("zh-CN")).toEqual({
      card: { words: "没有可核对的文档：无法读取这些文档。", next: "again" },
      button: "check",
    });
  });

  // protects=a run that started and broke still shows Check failed, not a card of its own; fails_when=a breakdown is shown as a refusal with the Check pill
  test.each(["failed", "timeout", "stalled", "plan-limit"] as const)(
    "%s is no refusal: the card is left to the failed check",
    async (problem) => {
      await expect(refusedWith(problem)).rejects.toThrow("The press left the card empty.");
    },
  );
});
