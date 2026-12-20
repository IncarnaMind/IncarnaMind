import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import { type AgentLaunch, ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  newMind,
  openDocumentAt,
  paletteFound,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  stubClipboard,
  urlsOpened,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/**
 * "Ask about this" (#101): words selected in a Document are handed to the User's own AI with their
 * checked page from the selection menu, ⌘J or ⌘K; with no AI connected, Ask isn't offered while
 * Add to note and Copy with citation stay.
 */

const REPEATED = "Margins recover within two quarters.";
const PAPER = buildPdf([
  { lines: ["Grocers studied across the eleven chains.", REPEATED] },
  { lines: ["Pooling the cuts, the recovery peaks in the second quarter.", REPEATED] },
]);

let dataDir: string;
let sources: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(home);
});

const typedIn = (url: string | undefined) =>
  new URL(url ?? "about:blank").searchParams.get("q") ?? "";

/** Connects Claude Code for the User's own AI without a built-in chat model, returning its MCP launch. */
async function connectClaudeCode(window: Page): Promise<AgentLaunch> {
  await assertNoBuiltInChatModel(window);
  return window.evaluate(async (allShared) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const secrets = await bridge.getSecretStorage();
    if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
      await bridge.acceptPlainTextSecretStorage();
    }
    await bridge.setAgentsEnabled(true);
    const connected = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [allShared],
      propose: true,
    });
    return connected.launch;
  }, ALL_SHARED_ID);
}

/** Reads the next waiting request handed to Claude Code over its MCP connection. */
async function readWaitingRequest(launch: AgentLaunch): Promise<{
  mindId: string | null;
  title: string;
  request: string;
}> {
  const agent = new Client({ name: "test-agent", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...launch, stderr: "pipe" }));
  try {
    const read = await agent.callTool({ name: "read_request", arguments: {} });
    expect(read.isError ?? false).toBe(false);
    return read.structuredContent as { mindId: string | null; title: string; request: string };
  } finally {
    await agent.close();
  }
}

/** The app with the paper beside a new Mind, and optionally the User's own AI connected. */
async function paperBesideMind({ ownAi = false, name = "Rate cuts", width = 1440 } = {}) {
  const path = join(sources, `${name}.pdf`);
  await writeFile(path, PAPER);
  const { app, window } = await launchApp(dataDir, { home });
  await setWindowSize(app, window, width, 900);
  await dismissChatSetup(window);
  const launch = ownAi ? await connectClaudeCode(window) : null;
  await addDocuments(window, [path]);
  await expectReadyDocuments(window, 1);
  await newMind(window);
  await window.keyboard.type("Margins");
  // Beside the Note, as from a Citation in it.
  await openDocumentAt(window, { documentId: await documentIdOf(window, name) });
  const layer = (page: number) =>
    window.getByTestId("viewer").locator(`[data-page-number="${page}"] .textLayer`);
  await expect(layer(2)).toContainText(REPEATED);
  return { app, window, layer, launch };
}

async function select(window: Page, layer: ReturnType<Page["locator"]>, words: string) {
  const all = words.split(" ");
  await layer.getByText(all.slice(0, 2).join(" ")).first().scrollIntoViewIfNeeded();
  await motionSettled(window);
  await slideSelect(window, layer, all.slice(0, 2).join(" "), {
    line: layer,
    words: all.slice(-2).join(" "),
  });
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
}

const chips = (window: Page) => window.getByTestId("composer-quote");

test("Ask about this hands the selected words and their page to the User's own AI", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, layer, launch } = await paperBesideMind({ ownAi: true });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    // The same sentence is on page 1 too: the handed-off request must cite page 2.
    await select(window, layer(2), "Margins recover within two quarters");
    const ask = window.getByTestId("viewer-selection-ask");
    await expect(ask).toContainText("Ask about this");
    await pointAndClick(window, ask);

    await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);
    await expect(window.getByTestId("copied-line")).toHaveText(
      "Opened Claude Code with your request typed. Send it there.",
    );
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    const [link] = await urlsOpened(app);
    expect(link?.startsWith("claude-cli://open?q=")).toBe(true);
    expect(typedIn(link)).toBe(
      "About my document “Rate cuts” in IncarnaMind, the words “Margins recover within two quarters”:",
    );

    const waiting = await readWaitingRequest(launch);
    expect(waiting.mindId).toBeNull();
    expect(waiting.title).toBe("Rate cuts");
    expect(waiting.request).toContain("(p. 2)");
    expect(waiting.request).toContain("Margins recover within two quarters");
    await expect
      .poll(() => window.evaluate(() => CSS.highlights.get("viewer-held-selection")?.size ?? 0))
      .toBe(0);
  } finally {
    await app.close();
  }
});

test("⌘J and ⌘K ask about the selected words, in Chinese", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  const { app, window, layer, launch } = await paperBesideMind({ ownAi: true });
  try {
    if (!launch) throw new Error("Expected Claude Code launch.");
    await setLanguage(window, "zh-CN");

    await select(window, layer(2), "Margins recover within two quarters");
    await expect(window.getByTestId("viewer-selection-ask")).toContainText("就此提问");
    await window.keyboard.press("ControlOrMeta+j");

    await expect(window.getByTestId("copied-line")).toHaveText(
      "已打开 Claude Code，请求已填好，在那里发送即可。",
    );
    await expect.poll(() => urlsOpened(app)).toHaveLength(1);
    expect(typedIn((await urlsOpened(app))[0])).toBe(
      "关于我在 IncarnaMind 中的文档“Rate cuts”里的“Margins recover within two quarters”：",
    );
    const first = await readWaitingRequest(launch);
    expect(first.title).toBe("Rate cuts");
    expect(first.request).toContain("（第 2 页）");
    expect(first.request).toContain("Margins recover within two quarters");

    await select(window, layer(1), "Grocers studied across the eleven chains");
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("就所选文字提问");
    await expect(paletteFound(window).filter({ hasText: "就所选文字提问" })).toHaveCount(1);
    await window.keyboard.press("Enter");

    await expect.poll(() => urlsOpened(app)).toHaveLength(2);
    expect(typedIn((await urlsOpened(app))[1])).toBe(
      "关于我在 IncarnaMind 中的文档“Rate cuts”里的“Grocers studied across the eleven chains”：",
    );
    const second = await readWaitingRequest(launch);
    expect(second.title).toBe("Rate cuts");
    expect(second.request).toContain("（第 1 页）");
    expect(second.request).toContain("Grocers studied across the eleven chains");
  } finally {
    await app.close();
  }
});

// With no model and no AI of the User's there is no assistant to ask in (#3767): the words can be
// added to the note or copied, never asked about.
test("with no AI, the selected words offer no Ask, by the menu, ⌘/ or ⌘K, and ⌘J puts them nowhere", async () => {
  const { app, window, layer } = await paperBesideMind({ ownAi: false });
  try {
    await expect(window.getByTestId("assistant")).toBeHidden();
    await select(window, layer(2), "Margins recover within two quarters");
    await expect(window.getByTestId("viewer-selection-ask")).toHaveCount(0);
    await expect(window.getByTestId("viewer-selection-add")).toBeVisible();
    await expect(window.getByTestId("viewer-selection-copy")).toBeVisible();
    await window.keyboard.press("ControlOrMeta+/");
    await expect(window.getByTestId("viewer-selection-add")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("viewer-selection-menu")).toHaveCount(0);

    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("the selected text");
    await expect(
      paletteFound(window).filter({ hasText: "Add the selected text to note" }),
    ).toHaveCount(1);
    await expect(
      paletteFound(window).filter({ hasText: "Copy the selected text with its citation" }),
    ).toHaveCount(1);
    await expect(
      paletteFound(window).filter({ hasText: "Ask about the selected text" }),
    ).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette-search")).toHaveCount(0);

    await select(window, layer(1), "Grocers studied across the eleven chains");
    await window.keyboard.press("ControlOrMeta+j");
    await expect(window.getByTestId("note-ask-connect")).toBeFocused();
    await expect(window.getByTestId("composer-input")).toBeHidden();
    await expect(chips(window)).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("with no AI, Add to note and Copy with citation stay and Copy works, in Chinese", async () => {
  const { app, window, layer } = await paperBesideMind({ ownAi: false });
  try {
    await setLanguage(window, "zh-CN");

    const copied = await stubClipboard(window);
    await select(window, layer(2), "Margins recover within two quarters");
    await expect(window.getByTestId("viewer-selection-ask")).toHaveCount(0);
    await expect(window.getByTestId("viewer-selection-add")).toHaveText("添加到笔记");
    await expect(window.getByTestId("viewer-selection-copy")).toHaveText("复制（含引用）");
    await pointAndClick(window, window.getByTestId("viewer-selection-copy"));
    await expect(window.getByTestId("copied-line")).toContainText("已复制，含引用");
    expect((await copied())["text/plain"]).toContain("Margins recover within two quarters");
  } finally {
    await app.close();
  }
});
