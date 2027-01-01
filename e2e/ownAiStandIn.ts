import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { checkCard, type LaunchOptions, launchApp, noteCheck, type RunningApp } from "./app";

export const OWN_AI_DRIVER_PATH = resolve(__dirname, "stress/noteOwnAiDriver.mjs");
const DRY_RUN_ACP_PATH = resolve(__dirname, "../eval/ownAiLive/dryRunFake.mjs");

/** Asserts that no built-in chat provider or chat model is set up in the app (#4256). */
export async function assertNoBuiltInChatModel(window: Page): Promise<void> {
  const state = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [providers, settings] = await Promise.all([core.listChatProviders(), core.getSettings()]);
    return { providerCount: providers.length, chatModel: settings.user.chatModel };
  });
  expect(state.providerCount, "Expected no built-in chat provider in the app (#4256)").toBe(0);
  expect(state.chatModel, "Expected no built-in chatModel in the app (#4256)").toBeNull();
}

/** Installs a shim invoking e2e/stress/noteOwnAiDriver.mjs as the User's own Claude Code CLI. */
export async function installOwnAiDriverShim(binDir: string): Promise<string> {
  if (process.platform === "win32") {
    const shim = join(binDir, "claude.cmd");
    await writeFile(shim, `@echo off\r\n"${process.execPath}" "${OWN_AI_DRIVER_PATH}" %*\r\n`);
    return shim;
  }
  const shim = join(binDir, "claude");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  await writeFile(shim, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(OWN_AI_DRIVER_PATH)} "$@"\n`);
  await chmod(shim, 0o755);
  return shim;
}

/**
 * Installs the scripted ACP v1 stand-in as the User's own Antigravity (`agy acp`), with `env` set
 * in the shim itself: the app hands the program an environment of its own.
 */
export async function installAcpDryRunShim(
  binDir: string,
  env: Record<string, string> = {},
): Promise<string> {
  const entries = Object.entries(env);
  if (process.platform === "win32") {
    const shim = join(binDir, "antigravity.cmd");
    const set = entries.map(([name, value]) => `set "${name}=${value}"\r\n`).join("");
    await writeFile(shim, `@echo off\r\n${set}"${process.execPath}" "${DRY_RUN_ACP_PATH}" %*\r\n`);
    return shim;
  }
  const shim = join(binDir, "antigravity");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const set = entries.map(([name, value]) => `export ${name}=${sq(value)}\n`).join("");
  await writeFile(
    shim,
    `#!/bin/sh\n${set}exec ${sq(process.execPath)} ${sq(DRY_RUN_ACP_PATH)} "$@"\n`,
  );
  await chmod(shim, 0o755);
  return shim;
}

/** Connects the scripted Claude Code stand-in with no built-in model set up in the app (#4256). */
export async function connectOwnAiStandIn(
  window: Page,
  folderIds: readonly string[] = [ALL_SHARED_ID],
): Promise<string> {
  pendingCiteScripts.clear();
  await assertNoBuiltInChatModel(window);
  return window.evaluate(
    async ({ ids }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const secrets = await core.getSecretStorage();
      if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
        await core.acceptPlainTextSecretStorage();
      }
      await core.setAgentsEnabled(true);
      const existing = (await core.getAgents()).pairings.find((p) => p.client === "claude-code");
      if (existing) {
        await core.updateAgent(existing.id, { folderIds: [...ids], propose: true });
        return existing.id;
      }
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [...ids],
        propose: true,
      });
      return pairing.id;
    },
    { ids: folderIds },
  );
}

/**
 * Launches the app with the scripted User's own AI stand-in wired (no built-in model set up in the
 * app), asserts `assertNoBuiltInChatModel`, and removes the temporary shim folder on `app.close()`.
 */
export async function launchWithOwnAi(
  dataDir: string,
  options: Omit<LaunchOptions, "fakeChat"> = {},
): Promise<RunningApp> {
  pendingCiteScripts.clear();
  const binDir = await mkdtemp(join(tmpdir(), "incarnamind-own-ai-bin-"));
  let running: RunningApp;
  try {
    const shim = options.ownAi ?? (await installOwnAiDriverShim(binDir));
    running = await launchApp(dataDir, { ...options, fakeChat: false, ownAi: shim });
  } catch (error) {
    await rm(binDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const close = running.app.close.bind(running.app);
  let closing: Promise<void> | undefined;
  running.app.close = () => {
    closing ??= close().finally(() =>
      rm(binDir, { recursive: true, force: true }).catch(() => undefined),
    );
    return closing;
  };
  await assertNoBuiltInChatModel(running.window);
  return running;
}

/** Per-check scenario overrides read by e2e/stress/checkDriverHelper.mjs from INCARNAMIND_STRESS_SCENARIO_DIR. */
export interface OwnAiCheckConfig {
  mode?: "normal" | "wait" | "signed-out" | "limit" | "error" | "stray-tool" | "org-plan-off";
  /** Reaches the plan's limit after this many parts of the check, resetting at `resetsAt`. */
  limitAfter?: number;
  resetsAt?: string;
  /** Ends with an error of the program's, in the words `says`, after this many parts of the check. */
  failAfter?: { parts: number; says: string };
  /**
   * Its service can't be reached after this many parts of the check: tries again while `retrying`,
   * then ends as Claude Code 2.1.348 does, with `status` and `says` as it gives them.
   */
  unreachableAfter?: { parts: number; status: number | null; says: string; retrying?: boolean };
  /** Its model's safety rules refuse any part of the check with this text in it. */
  refuses?: string;
  holdFile?: string;
  /** Holds on `holdFile` starting at this round (0-indexed; defaults to 0). */
  holdAfter?: number;
  stepFile?: string;
  readyFile?: string;
  logFile?: string;
  batchDelayMs?: number;
  /** Says of every figure its table works out that it is meant to be exactly that (#5150). */
  figuresMeant?: boolean;
  truth?: Array<{
    match: string;
    verdict: string;
    retryVerdict?: string;
    retryExplanation?: string;
    sourceQuote?: string;
    explanation?: string;
    change?: { replace: string; with: string };
    working?: {
      inputs: Array<{ name: string; value: number; sourceQuote: string }>;
      expression: string;
      figure: string;
    };
  }>;
}

/** Writes check.json inside `scenarioDir` for the next sealed Check run on noteOwnAiDriver.mjs. */
export async function writeOwnAiCheckConfig(
  scenarioDir: string,
  config: OwnAiCheckConfig | null,
): Promise<void> {
  await mkdir(scenarioDir, { recursive: true });
  const target = join(scenarioDir, "check.json");
  if (config === null) {
    await rm(target, { force: true });
    return;
  }
  await writeFile(target, JSON.stringify(config));
}

/** Writes control.json inside `scenarioDir` for CLI-level faults (`signedOut`, `versionFail`, `version`, `summaryFail`, `callHelpFail`, `callHelpEmpty`). */
export async function writeOwnAiControl(
  scenarioDir: string,
  control: {
    signedOut?: boolean;
    versionFail?: boolean;
    version?: string;
    summaryFail?: boolean;
    callHelpFail?: boolean;
    callHelpEmpty?: boolean;
  } | null,
): Promise<void> {
  await mkdir(scenarioDir, { recursive: true });
  const target = join(scenarioDir, "control.json");
  if (control === null) {
    await rm(target, { force: true });
    return;
  }
  await writeFile(target, JSON.stringify(control));
}

/** Runs Check against Documents on the current Note selection via the Command Palette (#4256). */
export async function checkSelectionOnOwnAi(
  window: Page,
  language: "en" | "zh-CN" = "en",
): Promise<void> {
  const label = language === "zh-CN" ? "对照文档核对" : "Check against Documents";
  const search = window.getByTestId("sidebar-search");
  const box = await search.boundingBox();
  const openedSidebar = !box || box.x < 0;
  if (openedSidebar) {
    await window.keyboard.press("ControlOrMeta+\\");
    await expect.poll(async () => (await search.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  }
  await search.click();
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const item = window.getByTestId("palette").locator('[data-key="command:check.againstDocuments"]');
  await expect(item).toContainText(label);
  await item.click();
  await expect(window.getByTestId("palette")).toHaveCount(0);
  if (openedSidebar) {
    await window.keyboard.press("ControlOrMeta+\\");
  }
}

export interface CiteScriptEntry {
  docId?: string;
  quoteMatch?: string;
  citeQuote?: string;
  rowSpan?: number;
  rawPassageQuote?: string;
  text?: string;
  before?: string;
  after?: string;
}

export interface CiteScriptScenario {
  mode: "cite-script";
  entries: readonly CiteScriptEntry[];
  target?: "note" | "reply" | "both";
  join?: "paragraphs" | "inline";
  paragraph?: string;
  reply?: string;
  /**
   * How a `cite-script` with `docId` entries lands: `"outside"` (default when `target !== "reply"`)
   * seeds Citations into the Note through a desktop agent connected from outside (which keeps every
   * Tool); `"files"` drives the Note's conversation through the note marker on the files path.
   */
  via?: "outside" | "files";
}

const pendingCiteScripts = new Map<string, CiteScriptScenario>();

const isCiteScript = (value: unknown): value is CiteScriptScenario =>
  typeof value === "object" &&
  value !== null &&
  (value as { mode?: unknown }).mode === "cite-script" &&
  Array.isArray((value as { entries?: unknown }).entries);

/** Reply kinds the seeded random walk's scripted AI can return (#5311). */
export const WALK_AI_REPLY_KINDS = [
  "words-only",
  "change-open",
  "suggestion-open",
  "change-here-suggest-other",
  "changes-two-notes",
  "table-cell",
  "table-whole",
  "fail-halfway",
] as const;

/** All scripted AI behaviours the seeded random walk exercises, including mid-run races and Stop. */
export const WALK_AI_KINDS = [...WALK_AI_REPLY_KINDS, "second-while-running", "stop"] as const;

export type WalkAiReplyKind = (typeof WALK_AI_REPLY_KINDS)[number];
export type WalkAiKind = (typeof WALK_AI_KINDS)[number];

export interface WalkAiScenario {
  mode: "walk";
  kind: WalkAiKind;
  seed: number;
  lang: "en" | "zh";
  delayMs?: number;
}

/** Configures the next scripted AI answer for the seeded random walk (`noteOwnAiDriver.mjs`). */
export async function writeWalkAiScenario(
  scenarioDir: string,
  config: Omit<WalkAiScenario, "mode">,
): Promise<void> {
  await writeOwnAiScenario(scenarioDir, { mode: "walk", ...config });
}

/** Clears scenario.json so a fresh walk or replay starts with the default stand-in reply. */
export async function clearOwnAiScenario(scenarioDir: string): Promise<void> {
  pendingCiteScripts.delete("");
  await rm(join(scenarioDir, "scenario.json"), { force: true });
}

/** Writes scenario.json (or scenario.<mindId>.json) for noteOwnAiDriver.mjs. */
export async function writeOwnAiScenario(
  scenarioDir: string,
  scenario: CiteScriptScenario | Record<string, unknown>,
  mindId?: string,
): Promise<void> {
  const key = mindId ?? "";
  if (isCiteScript(scenario as Record<string, unknown>)) {
    pendingCiteScripts.set(key, scenario as CiteScriptScenario);
  } else {
    pendingCiteScripts.delete(key);
  }
  await mkdir(scenarioDir, { recursive: true });
  const target = mindId
    ? join(scenarioDir, `scenario.${mindId}.json`)
    : join(scenarioDir, "scenario.json");
  await writeFile(target, JSON.stringify(scenario));
}

type McpToolResult = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { text?: string }[];
};

async function callOutsideTool(
  agent: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = (await agent.callTool({ name, arguments: args })) as McpToolResult;
  if (result.isError) {
    throw new Error(`Outside agent ${name} failed: ${result.content?.[0]?.text ?? "unknown"}`);
  }
  return result.structuredContent ?? {};
}

/**
 * Seeds cited Note content through a desktop agent connected from outside (which keeps every Tool:
 * `read_passages`, `cite`, `read_mind`, `propose_changes`), accepts any waiting Proposal it creates,
 * and disconnects the temporary outside pairing so the spec's own setup stays untouched (#4392).
 */
export async function seedCitedNoteFromOutside(
  window: Page,
  mindId: string,
  scenario: CiteScriptScenario,
): Promise<void> {
  const connected = await window.evaluate(
    async ({ ids }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const secrets = await core.getSecretStorage();
      if (secrets.protection === "plain-text" && !secrets.plainTextAccepted) {
        await core.acceptPlainTextSecretStorage();
      }
      await core.setAgentsEnabled(true);
      const { pairing, launch } = await core.connectAgent({
        name: "Outside Desktop Seeder",
        folderIds: [...ids],
        propose: true,
      });
      return { pairingId: pairing.id, launch };
    },
    { ids: [ALL_SHARED_ID] },
  );
  const agent = new Client({ name: "e2e-outside-seeder", version: "1.0.0" });
  try {
    await agent.connect(new StdioClientTransport({ ...connected.launch, stderr: "pipe" }));
    const handleRe = /\[:\d+\.\d+[a-z]{2}\]/g;
    const stripHandles = (line: string) => line.replace(/\[:\d+\.\d+[a-z]{2}\]\s*/g, "").trim();
    const readAllPassages = async (docId: string) => {
      const out: Array<{ passageId?: string; text?: string; page?: number; location?: string }> =
        [];
      let from: number | undefined;
      for (let page = 0; page < 40; page += 1) {
        const read = await callOutsideTool(agent, "read_passages", {
          documentId: docId,
          cited: true,
          ...(from !== undefined ? { from } : {}),
        });
        const passages = Array.isArray(read.passages)
          ? (read.passages as Array<{
              passageId?: string;
              text?: string;
              page?: number;
              location?: string;
            }>)
          : [];
        out.push(...passages);
        if (typeof read.next !== "number" || passages.length === 0) break;
        from = read.next;
      }
      return out;
    };
    const needsMind = scenario.entries.some(
      (entry) => typeof entry.text === "string" && entry.text.includes("{{MIND}}"),
    );
    const mindMarkdown = needsMind
      ? String((await callOutsideTool(agent, "read_mind", { mindId })).markdown ?? "")
      : "";
    const parts: string[] = [];
    const directItems: Array<{
      text: string;
      docId?: string;
      passageId?: string;
      page?: number;
      quote?: string;
      rawMisquote?: boolean;
      scanHandle?: string;
      attrs?: Record<string, unknown>;
    }> = [];
    let needsDirectEditorInsert = false;
    for (const entry of scenario.entries) {
      let token = "";
      let directAttrs: Record<string, unknown> | undefined;
      let directPassageId: string | undefined;
      let directPage: number | undefined;
      let directQuote: string | undefined;
      let isRawMisquote = false;
      if (entry.docId) {
        const passages = await readAllPassages(entry.docId);
        const passage =
          (entry.quoteMatch
            ? passages.find((p) => String(p.text ?? "").includes(entry.quoteMatch ?? ""))
            : null) ??
          passages[0] ??
          null;
        if (passage && (entry.citeQuote || entry.rowSpan)) {
          let quote = entry.citeQuote ?? "";
          if (!quote && entry.rowSpan) {
            const lines = String(passage.text ?? "")
              .split("\n")
              .map(stripHandles)
              .filter(Boolean);
            const at = entry.quoteMatch
              ? lines.findIndex((line) => line.includes(entry.quoteMatch ?? ""))
              : 0;
            const start = at >= 0 ? at : 0;
            quote = lines.slice(start, start + entry.rowSpan).join("\n");
          }
          const cited = await callOutsideTool(agent, "cite", {
            citations: [{ passageId: passage.passageId, quote }],
          });
          const list = Array.isArray(cited.citations)
            ? (cited.citations as Array<{ cite?: string | null }>)
            : [];
          token = list[0]?.cite ? String(list[0].cite) : "";
        } else if (passage && entry.rawPassageQuote) {
          needsDirectEditorInsert = true;
          const placeRange = String(passage.location ?? "").match(/(\d+)(?:\s*[–-]\s*(\d+))?/);
          const rangeFrom = placeRange
            ? Number(placeRange[1])
            : typeof passage.page === "number"
              ? passage.page
              : null;
          const rangeTo = placeRange ? Number(placeRange[2] ?? placeRange[1]) : rangeFrom;
          if (passage.passageId) {
            const base = await window.evaluate(
              async ({ pid, q }) => {
                const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                const cited = await core.citePassage({ passageId: pid, text: q });
                return cited ? (cited as unknown as Record<string, unknown>) : null;
              },
              {
                pid: passage.passageId,
                q: entry.quoteMatch ?? stripHandles(String(passage.text ?? "")),
              },
            );
            if (base) {
              directAttrs = {
                ...base,
                ...(rangeFrom !== null &&
                  rangeTo !== null && {
                    pageFrom: rangeFrom,
                    pageTo: rangeTo,
                    location: { kind: "page", from: rangeFrom, to: rangeTo },
                  }),
                quote: entry.rawPassageQuote,
                check: "not-found",
                checkReason: "quote-not-on-pages",
              };
            }
          }
          if (!directAttrs) {
            isRawMisquote = true;
            directPassageId = passage.passageId;
            directPage = rangeFrom ?? 1;
            directQuote = entry.rawPassageQuote;
          }
        } else if (passage) {
          const text = String(passage.text ?? "");
          if (entry.quoteMatch && text.includes(entry.quoteMatch)) {
            const before = text.slice(0, text.indexOf(entry.quoteMatch));
            const allBefore = before.match(handleRe);
            token = allBefore?.at(-1) ?? "";
          }
          if (!token) {
            const match = text.match(handleRe);
            token = match?.[0] ?? "";
          }
          if (passage.passageId) {
            const probed = await window.evaluate(
              async ({ pid, q }) => {
                const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
                const res = await core.citePassage({ passageId: pid, text: q });
                return res && res.check === "cant-check"
                  ? (res as unknown as Record<string, unknown>)
                  : null;
              },
              { pid: passage.passageId, q: entry.quoteMatch ?? stripHandles(text) },
            );
            if (probed) {
              needsDirectEditorInsert = true;
              directAttrs = probed;
            }
          }
        }
      }
      const template =
        typeof entry.text === "string"
          ? entry.text.replaceAll("{{MIND}}", mindMarkdown)
          : `${entry.before ?? "Source note"} {{H}}${entry.after ?? "."}`;
      parts.push(template.replaceAll("{{H}}", token));
      directItems.push({
        text: template,
        docId: entry.docId,
        passageId: directPassageId,
        page: directPage,
        quote: directQuote,
        rawMisquote: isRawMisquote,
        scanHandle: token || undefined,
        attrs: directAttrs,
      });
    }
    const read = await callOutsideTool(agent, "read_mind", { mindId, named: true });
    const hasContent = typeof read.markdown === "string" && read.markdown.trim().length > 0;
    if (needsDirectEditorInsert) {
      await window.evaluate(
        async ({ items, joinMode }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await core.listDocuments();
          const editorEl = document.querySelector<HTMLElement>(
            '[data-testid="tab-group"][data-focused] [data-testid="mind-editor"], [data-testid="mind-editor"]',
          );
          const editor = (editorEl as unknown as { editor?: Editor } | null)?.editor;
          if (!editor) throw new Error("No active mind-editor for direct citation seed.");
          const buildNodes = (item: (typeof items)[number]) => {
            let attrs = item.attrs ?? null;
            if (!attrs && item.rawMisquote && item.docId && item.passageId) {
              const doc = docs.find((d) => d.id === item.docId);
              if (doc) {
                attrs = {
                  passageId: item.passageId,
                  documentId: doc.id,
                  documentName: doc.name,
                  contentHash: doc.contentHash,
                  pageFrom: item.page ?? 1,
                  pageTo: item.page ?? 1,
                  location: { kind: "page", from: item.page ?? 1, to: item.page ?? 1 },
                  quote: item.quote ?? "",
                  check: "not-found",
                  checkReason: "quote-not-on-pages",
                };
              }
            }
            const segments = item.text.split("{{H}}");
            const out: Array<Record<string, unknown>> = [];
            for (let idx = 0; idx < segments.length; idx += 1) {
              const seg = segments[idx];
              if (seg) out.push({ type: "text", text: seg });
              if (idx < segments.length - 1 && attrs) {
                out.push({ type: "citation", attrs });
              }
            }
            return out;
          };
          const content =
            joinMode === "inline"
              ? [{ type: "paragraph", content: items.flatMap(buildNodes) }]
              : items.map((item) => ({ type: "paragraph", content: buildNodes(item) }));
          const docSize = editor.state.doc.content.size;
          const isEmpty = editor.state.doc.textContent.trim().length === 0;
          if (isEmpty) {
            editor.commands.setContent({ type: "doc", content });
          } else {
            editor.commands.insertContentAt(docSize, content);
          }
        },
        { items: directItems, joinMode: scenario.join ?? "paragraphs" },
      );
      await window.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      const scanItems = directItems.filter(
        (item) => item.attrs?.check === "cant-check" && item.scanHandle,
      );
      for (const item of scanItems) {
        // Trigger `citedPages.citationsMade` via the real outside MCP `report_check` path so
        // scanned page pictures render on the Citation card without touching the seeded Note.
        const warmed = await callOutsideTool(agent, "create_mind", {
          title: "__scan-page-warm__",
          markdown: String(item.attrs?.quote ?? "Scan check."),
        });
        const warmId = typeof warmed.mindId === "string" ? warmed.mindId : "";
        if (!warmId) continue;
        try {
          const drawn = await callOutsideTool(agent, "check_mind_yourself", { mindId: warmId });
          const sentences = Array.isArray(drawn.sentences)
            ? (drawn.sentences as Array<{ n?: number }>)
            : [];
          const firstN = sentences[0]?.n;
          if (typeof drawn.task === "string" && typeof firstN === "number") {
            await callOutsideTool(agent, "report_check", {
              mindId: warmId,
              task: drawn.task,
              results: [{ n: firstN, verdict: "supported", cites: [item.scanHandle] }],
            });
          }
        } finally {
          await window
            .evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              await core.deleteMind(id);
            }, warmId)
            .catch(() => undefined);
        }
      }
      return;
    }
    const sep = scenario.join === "inline" ? "" : "\n\n";
    const assembled = parts.join(sep);
    const proposed = await callOutsideTool(agent, "propose_changes", {
      mindId,
      ...(typeof read.version === "string" ? { version: read.version } : {}),
      changes: [
        {
          paragraph: scenario.paragraph ?? (hasContent ? "¶end+" : "¶0+"),
          text: assembled,
        },
      ],
    });
    if (proposed.status === "waiting") {
      const acceptAll = window
        .locator('[data-testid="tab-group"][data-focused] [data-testid="proposals-accept-all"]')
        .or(window.getByTestId("proposals-accept-all"))
        .first();
      await expect(acceptAll).toBeVisible({ timeout: 15_000 });
      await acceptAll.click();
      await expect(acceptAll).toHaveCount(0, { timeout: 15_000 });
    } else if (proposed.status === "applied") {
      const dismiss = window.getByTestId("applied-card-dismiss").first();
      if (await dismiss.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await dismiss.click();
        await expect(dismiss).toHaveCount(0, { timeout: 10_000 });
      }
    }
    await window.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  } finally {
    await agent.close().catch(() => undefined);
    await window
      .evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.disconnectAgent(id);
      }, connected.pairingId)
      .catch(() => undefined);
  }
}

/**
 * Checks the focused Note in its own-AI conversation on the files path (`report_check` with
 * `{ file, quote }` cites) and clicks Add all on the Check card so the Citations land in the Note.
 */
export async function checkAndCiteInNote(
  window: Page,
  prompt = "Check this Note against my Documents.",
  options?: { timeout?: number },
): Promise<void> {
  const timeout = options?.timeout ?? 30_000;
  await askNoteOwnAi(window, prompt, { forceConversation: true, timeout });
  const card = await checkCard(window);
  const addAll = card.getByTestId("found-passages-add");
  await expect(addAll).toBeVisible({ timeout });
  await addAll.click();
  await expect(card.getByTestId("health-notYetCited")).toHaveCount(0, { timeout });
  await window.keyboard.press("Escape");
  await expect(noteCheck(window)).toBeVisible();
}

/** Opens the Note's own-AI conversation drawer/column if a reply is currently folded. */
export async function ensureReplyOpen(window: Page): Promise<void> {
  const reply = window.getByTestId("note-column-reply");
  if ((await reply.count()) > 0 && (await reply.last().isVisible())) return;
  const opener = window
    .getByTestId("note-ask-pill-open")
    .or(window.getByTestId("note-ask-handle-toggle"))
    .first();
  if ((await opener.count()) > 0) await opener.click();
  await expect(reply.last()).toBeVisible({ timeout: 15_000 });
}

/** Sends a request through the Note's own-AI input and waits for the turn to settle. */
export async function askNoteOwnAi(
  window: Page,
  prompt: string,
  options?: { openReply?: boolean; forceConversation?: boolean; timeout?: number },
): Promise<void> {
  const input = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
    .or(window.locator('[data-testid="note-ask-input"]:visible'))
    .first();
  await expect(input).toBeVisible();
  const mindId = await input.evaluate(
    (el) =>
      el.getAttribute("data-mind-id") ??
      el.closest<HTMLElement>("[data-mind-id]")?.getAttribute("data-mind-id") ??
      null,
  );
  const script = !options?.forceConversation
    ? ((mindId ? pendingCiteScripts.get(mindId) : undefined) ?? pendingCiteScripts.get(""))
    : undefined;
  if (
    mindId &&
    script &&
    script.via !== "files" &&
    script.target !== "reply" &&
    script.entries.some((entry) => Boolean(entry.docId))
  ) {
    await seedCitedNoteFromOutside(window, mindId, script);
    return;
  }
  const countTurns = () =>
    window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const convId = id ? await core.latestNoteConversation(id) : null;
      if (!convId) return { count: 0, outcome: "none" as string };
      const turns = await core.noteConversation(convId);
      return { count: turns.length, outcome: turns.at(-1)?.outcome ?? "none" };
    }, mindId);
  const before = await countTurns();
  await input.click();
  await input.fill(prompt);
  await input.press("Enter");
  await expect
    .poll(
      async () => {
        const now = await countTurns();
        if (now.count <= before.count) return "pending";
        return now.outcome;
      },
      { timeout: options?.timeout ?? 30_000 },
    )
    .toBe("landed");
  const stop = window.getByTestId("note-ask-stop");
  await expect(stop).toHaveCount(0, { timeout: 15_000 });
  if (options?.openReply) await ensureReplyOpen(window);
}
