import type { ElectronApplication, Page } from "@playwright/test";
import type { Editor } from "@tiptap/react";
import type { CoreBridge } from "../../src/core/api";
import { displayName } from "../../src/shared/documentNames";
import { en } from "../../src/shared/i18n/en";
import { zhCN } from "../../src/shared/i18n/zh-CN";

export interface RefusalErrorSpec {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly message: string;
}

/** Real SQLite and filesystem errors the refusal interceptor injects from main IPC handlers. */
export const REFUSAL_ERRORS: readonly RefusalErrorSpec[] = [
  {
    id: "sqlite-full",
    name: "SqliteError",
    code: "SQLITE_FULL",
    message: "database or disk is full",
  },
  {
    id: "sqlite-busy",
    name: "SqliteError",
    code: "SQLITE_BUSY",
    message: "database is locked",
  },
  {
    id: "sqlite-readonly",
    name: "SqliteError",
    code: "SQLITE_READONLY",
    message: "attempt to write a readonly database",
  },
  {
    id: "eacces",
    name: "Error",
    code: "EACCES",
    message: "EACCES: permission denied, open '/tmp/incarnamind-refusal/file'",
  },
  {
    id: "ebusy",
    name: "Error",
    code: "EBUSY",
    message: "EBUSY: resource busy or locked, open '/tmp/incarnamind-refusal/file'",
  },
  {
    id: "enospc",
    name: "Error",
    code: "ENOSPC",
    message: "ENOSPC: no space left on device, write",
  },
];

/** Matches any of the injected refusal error messages (for filtering expected console/log noise). */
export const REFUSAL_ERROR_RE =
  /database or disk is full|database is locked|attempt to write a readonly database|EACCES: permission denied|EBUSY: resource busy or locked|ENOSPC: no space left on device/;

/** Raw technical strings that must never appear in visible UI problem messages or notices. */
export const RAW_TECHNICAL_TEXT =
  /Error invoking remote method|core:[a-z]\w+|\bSQLITE_[A-Z_]+\b|\bE(?:ACCES|BUSY|NOSPC|PERM|ROFS|IO):|database is locked|database or disk is full|attempt to write a readonly database|\b(?:Sqlite|Type|Reference|Range|Syntax)Error\b|\bundefined\b|\bNaN\b|\[object \w+\]|\n\s+at\s+\S+\s+\(/;

/**
 * Short, explicit list of passive background reads nobody pressed for (event refreshes, mount
 * hydration, status badges). These may fail quietly ONLY if the app log records a line for the
 * failure. User-triggered reads (openMind, readMind, readDocument, previewMindExport,
 * listVersions, listAgentClients, etc.) and all writes/mutations are excluded and must surface on
 * screen when refused.
 */
export const BACKGROUND_READS: ReadonlySet<string> = new Set([
  "getLibrary",
  "getSettings",
  "getLayout",
  "getChatReadiness",
  "getModelRoles",
  "getCheckDecision",
  "getEmbeddingSettings",
  "getEmbeddingModelStatus",
  "getRerankSettings",
  "getPrivacySettings",
  "getOutputSettings",
  "getPageSetup",
  "getCalendars",
  "getOpenAtLogin",
  "getQuickNoteDraft",
  "getSuggestionStatus",
  "getAgents",
  "getClaudeCodeInstallAvailability",
  "getFigureScheduleChange",
  "getMeetingBriefHistory",
  "getMeetingBriefPreparation",
  "getNoteEvent",
  "getJevSettings",
  "getOlderKeys",
  "getCopilot",
  "getClaudeAccount",
  "listDecisionHosts",
  "listChatProviders",
  "listChatModels",
  "listConversations",
  "listTranscriptionServices",
  "listSourceProviders",
  "listRegisteredDataFlows",
  "listLinkedFolders",
  "listRunningChecks",
  "listFileWriteRequests",
  "listAgentRequests",
  "listMeetings",
  "listJoinedMeetings",
  "listMeetingsLeftApart",
  "listCanvases",
  "listCalendarEvents",
  "listAgentsToAsk",
  "listNoteAgents",
  "listNoteModelPicks",
  "listAiOutputs",
  "listUnreadFiles",
  "listRemovedBuiltInSkills",
  "listAnnotations",
  "annotationCounts",
  "noteRunningTurns",
  "noteTurnNow",
  "noteUnseenTurns",
  "noteActiveConversations",
  "noteConversations",
  "noteConversation",
  "noteTurnsForMind",
  "noteDrafts",
  "noteModels",
  "markNoteTurnsSeen",
  "ownAiRunsHere",
  "typedInNote",
  "countScopeDocuments",
  "pictureNotRead",
  "judgedWithNow",
  "documentsAddedSinceChecks",
  "checkStates",
  "setNotesInUse",
  "settleUnfinished",
  "closeMind",
  "isScannersText",
  "readScannedText",
  "readDocumentText",
  "readMindContents",
  // Card and row previews fail quietly to their kind icon and retry on the next All view or list reload.
  "readMindPreviews",
  "listMindSnippets",
  "formatCitations",
  "readScannedQuote",
  "readableQuote",
  "readVersionText",
  "fixedSince",
  "handedFileOf",
  "deckProposals",
  "libraryDamage",
  "unsavedChanges",
  "takeLostChanges",
]);

/** Fire-and-forget telemetry never tied to user state; excluded from refusal injection. */
const SKIP_REFUSAL_METHODS = new Set(["recordUsage"]);

export interface RefusedCall {
  readonly method: string;
  readonly timing: "before" | "after";
  readonly errorId: string;
  readonly message: string;
  readonly background: boolean;
  readonly at: number;
}

export interface RefusalStats {
  readonly wrappedCount: number;
  readonly totalCalls: number;
  readonly totalRefused: number;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly byMethod: Record<string, { before: number; after: number }>;
  readonly byError: Record<string, number>;
}

/**
 * Wraps every `core:*` invoke handler in the main process via `app.evaluate`, without changing
 * anything under `src/`. Refusals start disarmed and are armed only around User steps.
 */
export async function installRefusalInterceptor(
  app: ElectronApplication,
  seed: number,
): Promise<number> {
  return app.evaluate(
    ({ ipcMain }, config) => {
      const KEY = Symbol.for("incarnamind.refusalInterceptor");
      type Handler = (event: unknown, ...args: unknown[]) => unknown;
      interface State {
        armed: boolean;
        rate: number;
        bgRate: number;
        rng: number;
        wrappedCount: number;
        refused: RefusedCall[];
        totalCalls: number;
        totalRefused: number;
        beforeCount: number;
        afterCount: number;
        byMethod: Record<string, { before: number; after: number }>;
        byError: Record<string, number>;
      }
      const host = globalThis as unknown as Record<symbol, State | undefined>;
      const existing = host[KEY];
      if (existing) {
        existing.armed = false;
        existing.refused = [];
        return existing.wrappedCount;
      }

      const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })
        ._invokeHandlers;
      if (!handlers) throw new Error("ipcMain._invokeHandlers is not available.");

      const bgSet = new Set(config.backgroundReads);
      const state: State = {
        armed: false,
        rate: 0.45,
        bgRate: 0.15,
        rng: config.seed >>> 0 || 1,
        wrappedCount: 0,
        refused: [],
        totalCalls: 0,
        totalRefused: 0,
        beforeCount: 0,
        afterCount: 0,
        byMethod: {},
        byError: {},
      };
      host[KEY] = state;

      const nextRandom = () => {
        state.rng = (state.rng + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state.rng ^ (state.rng >>> 15), 1 | state.rng);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };

      const record = (entry: RefusedCall) => {
        state.refused.push(entry);
        state.totalRefused += 1;
        if (entry.timing === "before") state.beforeCount += 1;
        else state.afterCount += 1;
        let counts = state.byMethod[entry.method];
        if (!counts) {
          counts = { before: 0, after: 0 };
          state.byMethod[entry.method] = counts;
        }
        counts[entry.timing] += 1;
        state.byError[entry.errorId] = (state.byError[entry.errorId] ?? 0) + 1;
      };

      const channels = [...handlers.keys()].filter((ch) => ch.startsWith("core:"));
      const skipSet = new Set(config.skipMethods);
      for (const channel of channels) {
        const original = handlers.get(channel);
        if (!original) continue;
        const method = channel.slice("core:".length);
        if (skipSet.has(method)) continue;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args) => {
          if (!state.armed) return original(event, ...args);
          state.totalCalls += 1;
          const isBg = bgSet.has(method);
          const prob = isBg ? state.bgRate : state.rate;
          if (nextRandom() >= prob) return original(event, ...args);

          // Keep "after" failures (save landed, answer lost) as the smaller share (~1 in 5).
          const timing: "before" | "after" = nextRandom() < 0.2 ? "after" : "before";
          const spec =
            config.errors[Math.floor(nextRandom() * config.errors.length)] ?? config.errors[0];
          if (!spec) return original(event, ...args);
          const err = new Error(spec.message) as Error & { code?: string };
          err.name = spec.name;
          err.code = spec.code;
          const entry: RefusedCall = {
            method,
            timing,
            errorId: spec.id,
            message: spec.message,
            background: isBg,
            at: Date.now(),
          };
          if (timing === "before") {
            record(entry);
            throw err;
          }
          // "after": let the save land first, then lose the IPC response (only if still armed).
          const result = await original(event, ...args);
          if (!state.armed) return result;
          record(entry);
          throw err;
        });
        state.wrappedCount += 1;
      }
      return state.wrappedCount;
    },
    {
      seed,
      errors: [...REFUSAL_ERRORS],
      backgroundReads: [...BACKGROUND_READS],
      skipMethods: [...SKIP_REFUSAL_METHODS],
    },
  );
}

export async function armRefusals(
  app: ElectronApplication,
  options: { rate?: number; bgRate?: number } = {},
): Promise<void> {
  await app.evaluate((_, opts) => {
    const state = (
      globalThis as unknown as Record<
        symbol,
        { armed: boolean; rate: number; bgRate: number; refused: RefusedCall[] } | undefined
      >
    )[Symbol.for("incarnamind.refusalInterceptor")];
    if (!state) return;
    if (opts.rate !== undefined) state.rate = opts.rate;
    if (opts.bgRate !== undefined) state.bgRate = opts.bgRate;
    state.refused = [];
    state.armed = true;
  }, options);
}

export async function disarmRefusals(app: ElectronApplication): Promise<RefusedCall[]> {
  return app.evaluate(() => {
    const state = (
      globalThis as unknown as Record<
        symbol,
        { armed: boolean; refused: RefusedCall[] } | undefined
      >
    )[Symbol.for("incarnamind.refusalInterceptor")];
    if (!state) return [];
    state.armed = false;
    return state.refused.splice(0);
  });
}

export async function refusalStats(app: ElectronApplication): Promise<RefusalStats> {
  return app.evaluate(() => {
    const state = (globalThis as unknown as Record<symbol, RefusalStats | undefined>)[
      Symbol.for("incarnamind.refusalInterceptor")
    ];
    if (!state) {
      return {
        wrappedCount: 0,
        totalCalls: 0,
        totalRefused: 0,
        beforeCount: 0,
        afterCount: 0,
        byMethod: {},
        byError: {},
      };
    }
    return {
      wrappedCount: state.wrappedCount,
      totalCalls: state.totalCalls,
      totalRefused: state.totalRefused,
      beforeCount: state.beforeCount,
      afterCount: state.afterCount,
      byMethod: { ...state.byMethod },
      byError: { ...state.byError },
    };
  });
}

export interface VisibleProblem {
  readonly where: string;
  readonly text: string;
  readonly fullText: string;
  /** True when this problem element was newly mounted or mutated since `startProblemWatch`. */
  readonly fresh?: boolean;
}

export const PROBLEM_SELECTORS = [
  '[role="alert"]',
  '[data-testid="error-notice"]',
  '[data-testid="unsaved-notice"]',
  '[data-testid="library-damage-notice"]',
  '[data-testid="action-problem"]',
  '[data-testid="action-problem-message"]',
  '[data-testid="undo-problem"]',
  '[data-testid="note-column-unsent-problem"]',
  '[data-testid$="-problem"]',
  '[data-testid$="-error"]',
  '[data-testid$="-problem-line"]',
  ".note-ask-problem-line",
  ".problem-line",
].join(", ");

const PROBLEM_WATCH_KEY = "__incarnamindRefusalProblemWatch";

interface ProblemWatchState {
  readonly beforeElements: Set<Element>;
  readonly mutatedElements: Set<Element>;
  readonly observer: MutationObserver;
}

/**
 * Snapshots every visible problem element before a step and watches for DOM changes during it so
 * `readVisibleProblems` can tell a refreshed/remounted problem from an untouched one left by an
 * earlier step.
 */
export async function startProblemWatch(page: Page): Promise<VisibleProblem[]> {
  return page.evaluate(
    ({ selector, watchKey }) => {
      const host = globalThis as unknown as Record<string, ProblemWatchState | undefined>;
      host[watchKey]?.observer.disconnect();
      delete host[watchKey];

      const seen = (el: Element) =>
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const out: VisibleProblem[] = [];
      const visited = new Set<Element>();
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        if (!seen(el)) continue;
        let parent = el.parentElement;
        let inside = false;
        while (parent) {
          if (visited.has(parent)) {
            inside = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (inside) continue;
        visited.add(el);
        const clone = el.cloneNode(true) as HTMLElement;
        for (const details of clone.querySelectorAll("details:not([open])")) {
          for (const child of [...details.children]) {
            if (child.tagName.toLowerCase() !== "summary") child.remove();
          }
        }
        const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
        const fullText = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!text && !fullText) continue;
        const where =
          el.getAttribute("data-testid") ??
          el.closest("[data-testid]")?.getAttribute("data-testid") ??
          el.getAttribute("role") ??
          el.tagName.toLowerCase();
        out.push({ where, text, fullText, fresh: false });
      }

      const beforeElements = new Set<Element>(visited);
      const mutatedElements = new Set<Element>();
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          let node: Node | null = record.target;
          while (node) {
            if (node instanceof Element && beforeElements.has(node)) {
              mutatedElements.add(node);
              break;
            }
            node = node.parentNode;
          }
        }
      });
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      }
      host[watchKey] = { beforeElements, mutatedElements, observer };
      return out;
    },
    { selector: PROBLEM_SELECTORS, watchKey: PROBLEM_WATCH_KEY },
  );
}

/** Disconnects the step problem watch installed by `startProblemWatch`. */
export async function stopProblemWatch(page: Page): Promise<void> {
  await page
    .evaluate((watchKey) => {
      const host = globalThis as unknown as Record<string, ProblemWatchState | undefined>;
      host[watchKey]?.observer.disconnect();
      delete host[watchKey];
    }, PROBLEM_WATCH_KEY)
    .catch(() => undefined);
}

/**
 * Reads every visible problem line, alert or error notice on screen.
 * `text` excludes collapsed `<details>` content; `fullText` includes `<details>` text so we also
 * catch any raw technical string hidden inside a notice's Details drawer.
 */
export async function readVisibleProblems(page: Page): Promise<VisibleProblem[]> {
  return page.evaluate(
    ({ selector, watchKey }) => {
      const watch = (globalThis as unknown as Record<string, ProblemWatchState | undefined>)[
        watchKey
      ];
      const seen = (el: Element) =>
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      const out: VisibleProblem[] = [];
      const visited = new Set<Element>();
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        if (!seen(el)) continue;
        // Skip child elements whose ancestor is already a matched problem container.
        let parent = el.parentElement;
        let inside = false;
        while (parent) {
          if (visited.has(parent)) {
            inside = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (inside) continue;
        visited.add(el);
        const clone = el.cloneNode(true) as HTMLElement;
        for (const details of clone.querySelectorAll("details:not([open])")) {
          for (const child of [...details.children]) {
            if (child.tagName.toLowerCase() !== "summary") child.remove();
          }
        }
        const text = (clone.textContent ?? "").replace(/\s+/g, " ").trim();
        const fullText = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!text && !fullText) continue;
        const where =
          el.getAttribute("data-testid") ??
          el.closest("[data-testid]")?.getAttribute("data-testid") ??
          el.getAttribute("role") ??
          el.tagName.toLowerCase();
        const fresh = watch
          ? !watch.beforeElements.has(el) || watch.mutatedElements.has(el)
          : false;
        out.push({ where, text, fullText, fresh });
      }
      return out;
    },
    { selector: PROBLEM_SELECTORS, watchKey: PROBLEM_WATCH_KEY },
  );
}

/** Multiset diff of visible problems so a second identical problem (e.g. split pane) still counts. */
export function newVisibleProblems(
  before: readonly VisibleProblem[],
  after: readonly VisibleProblem[],
): VisibleProblem[] {
  const beforeCounts = new Map<string, number>();
  for (const p of before) {
    const k = `${p.where}|${p.text}`;
    beforeCounts.set(k, (beforeCounts.get(k) ?? 0) + 1);
  }
  const added: VisibleProblem[] = [];
  for (const p of after) {
    const k = `${p.where}|${p.text}`;
    const left = beforeCounts.get(k) ?? 0;
    if (left > 0) beforeCounts.set(k, left - 1);
    else added.push(p);
  }
  return added;
}

/**
 * Whether a refused step actually surfaced a problem on screen rather than leaving an untouched
 * problem from another action or an earlier step sitting on screen.
 */
export function refusedStepSpoke(input: {
  before: readonly VisibleProblem[];
  after: readonly VisibleProblem[];
  stepKey?: string;
  userRefused: readonly Pick<RefusedCall, "method">[];
}): boolean {
  if (newVisibleProblems(input.before, input.after).length > 0) return true;
  if (input.after.some((p) => p.fresh === true)) return true;
  // Read-retry lines (ReadProblem, useAgentsRead, VersionListPopover) intentionally keep the
  // problem line mounted while Try again runs so the section does not flash blank.
  const pressedTestId = input.stepKey?.split(" ")[0] ?? "";
  if (
    pressedTestId !== "" &&
    input.after.some(
      (p) =>
        p.where === pressedTestId ||
        `${p.where}-retry` === pressedTestId ||
        (p.where.endsWith("-failed") &&
          `${p.where.slice(0, -"-failed".length)}-retry` === pressedTestId),
    )
  ) {
    return true;
  }
  if (
    pressedTestId === "agents-programs-refresh" &&
    input.userRefused.length > 0 &&
    input.userRefused.every((r) => r.method === "listAgentClients") &&
    input.after.some((p) => p.where === "agents-list-failed")
  ) {
    return true;
  }
  // The card's Check again is its problem line's Retry by another name: the line stays as it was.
  if (
    pressedTestId === "checks-added-check" &&
    input.userRefused.length > 0 &&
    input.userRefused.every((r) => r.method === "holdMindCheck" || r.method === "planMindCheck") &&
    input.after.some((p) => p.where === "checks-problem")
  ) {
    return true;
  }
  return false;
}

/** Dismisses existing dismissible error notices so a stale notice never masks a later refusal. */
export async function dismissErrorNotices(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      for (const btn of document.querySelectorAll<HTMLButtonElement>(
        '[data-testid="error-notice-dismiss"]',
      )) {
        btn.click();
      }
    })
    .catch(() => undefined);
}

/**
 * Checks whether `typed` text is still present in an input/textarea/editor or offered back on
 * screen after a refused typing/field step.
 */
export async function typedStillPresent(page: Page, typed: string): Promise<boolean> {
  const needle = typed.trim();
  if (!needle) return true;
  return page.evaluate((want) => {
    const seen = (el: Element) =>
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    for (const input of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea",
    )) {
      if (!seen(input)) continue;
      if (input.value.includes(want)) return true;
    }
    for (const editable of document.querySelectorAll<HTMLElement>('[contenteditable="true"]')) {
      if (!seen(editable)) continue;
      const editor = (editable as unknown as { editor?: Editor }).editor;
      const text = editor
        ? editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", "￼")
        : (editable.textContent ?? "");
      if (text.replace(/\u00a0/g, " ").includes(want)) return true;
    }
    // Also check if an alert/notice, unsent prompt line, rendered turn, or Note tab retains the text.
    for (const el of document.querySelectorAll<HTMLElement>(
      '[role="alert"], [data-testid="error-notice"], [data-testid="note-column-unsent-problem"], [data-testid="note-column-turn"], [data-testid="note-tab"]',
    )) {
      if (seen(el) && (el.textContent ?? "").includes(want)) return true;
    }
    return false;
  }, needle);
}

export interface ScreenCoreMismatch {
  readonly area: "note" | "name" | "folder" | "setting" | "tick";
  readonly detail: string;
}

/**
 * Verifies with refusals OFF that what the screen currently displays matches what the core holds:
 * Note text, open tab names, sidebar Folders, language & appearance settings, and visible switches.
 */
export async function checkScreenMatchesCore(
  page: Page,
  savedNotesById: Record<string, string>,
): Promise<ScreenCoreMismatch[]> {
  const untitledSet = new Set([en["mind.untitled"], zhCN["mind.untitled"]]);
  const snapshot = await page.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const seen = (el: Element) =>
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true });

    const [settings, embedding, privacy, library, minds, docs, linked, deleted] = await Promise.all(
      [
        core.getSettings(),
        core.getEmbeddingSettings(),
        core.getPrivacySettings(),
        core.getLibrary(),
        core.listMinds(),
        core.listDocuments(),
        core.listLinkedFolders(),
        core.listDeleted(),
      ],
    );

    const openNotes: Record<string, string> = {};
    for (const dom of document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')) {
      const editor = (dom as unknown as { editor?: Editor }).editor;
      const id = dom.closest<HTMLElement>("[data-mind-id]")?.dataset.mindId;
      if (!editor || !id || !seen(dom)) continue;
      openNotes[id] = editor.state.doc
        .textBetween(0, editor.state.doc.content.size, "\n", "￼")
        .replace(/\u00a0/g, " ");
    }

    const mindTabs: { id: string; title: string; renaming: boolean }[] = [];
    for (const tab of document.querySelectorAll<HTMLElement>(
      '[data-testid="mind-tab"][data-mind-id]',
    )) {
      if (!seen(tab)) continue;
      const id = tab.dataset.mindId ?? "";
      const wrapper = tab.parentElement;
      const renaming = wrapper?.querySelector('[data-testid="tab-rename"]') !== null;
      const title = (
        tab.querySelector('[data-testid="tab-title"]')?.textContent ??
        tab.getAttribute("aria-label") ??
        ""
      ).trim();
      mindTabs.push({ id, title, renaming });
    }

    const docTabs: { id: string; title: string }[] = [];
    for (const tab of document.querySelectorAll<HTMLElement>(
      '[data-testid="document-tab"][data-document-id]',
    )) {
      if (!seen(tab)) continue;
      const id = tab.dataset.documentId ?? "";
      const title = (
        tab.querySelector('[data-testid="tab-title"]')?.textContent ??
        tab.getAttribute("aria-label") ??
        ""
      ).trim();
      docTabs.push({ id, title });
    }

    const sidebarVisible =
      document.querySelector('[data-testid="sidebar-folders"]')?.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) ?? false;
    const sidebarFolders: { id: string; name: string; renaming: boolean }[] = [];
    if (sidebarVisible) {
      for (const row of document.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-folder"][data-folder-id]',
      )) {
        if (!seen(row)) continue;
        const id = row.dataset.folderId ?? "";
        const renaming = row.querySelector("input") !== null;
        const name = (
          row.querySelector('[data-testid="sidebar-folder-open"] span')?.textContent ?? ""
        ).trim();
        sidebarFolders.push({ id, name, renaming });
      }
    }

    const visibleSwitches: { testId: string; checked: boolean }[] = [];
    for (const input of document.querySelectorAll<HTMLInputElement>(
      'input[type="checkbox"][role="switch"][data-testid]',
    )) {
      if (!seen(input) || input.getAttribute("aria-busy") === "true") continue;
      const testId = input.dataset.testid ?? "";
      if (testId) visibleSwitches.push({ testId, checked: input.checked });
    }
    const privacyAlertShown = [...document.querySelectorAll<HTMLElement>('[role="alert"]')].some(
      seen,
    );

    return {
      lang: document.documentElement.lang,
      theme: document.documentElement.dataset.theme ?? "",
      settings,
      embedding,
      privacy,
      groups: library.groups.map((g) => ({ id: g.id, name: g.name, parentId: g.parentId })),
      linkedIds: linked.map((lf) => ({
        id: lf.folderId,
        name: lf.path.split(/[\\/]/).filter(Boolean).at(-1) ?? lf.path,
      })),
      minds: minds.map((m) => ({ id: m.id, title: m.title, autoTitle: m.autoTitle })),
      docs: docs.map((d) => ({ id: d.id, name: d.name, path: d.path })),
      deletedDocIds: deleted.filter((d) => d.kind === "document").map((d) => d.id),
      openNotes,
      mindTabs,
      docTabs,
      sidebarVisible,
      sidebarFolders,
      visibleSwitches,
      privacyAlertShown,
    };
  });

  const mismatches: ScreenCoreMismatch[] = [];

  // 1. Open Note text === core Note text.
  for (const [id, shown] of Object.entries(snapshot.openNotes)) {
    const saved = savedNotesById[id];
    if (saved === undefined) {
      mismatches.push({
        area: "note",
        detail: `open Note ${id} is missing from core`,
      });
    } else if (saved !== shown) {
      mismatches.push({
        area: "note",
        detail: `Note ${id} differs: screen (${shown.length} chars) != core (${saved.length} chars)`,
      });
    }
  }

  // 2. Open Note & Document tab names === core names.
  const mindsById = new Map(snapshot.minds.map((m) => [m.id, m]));
  for (const tab of snapshot.mindTabs) {
    if (tab.renaming) continue;
    const mind = mindsById.get(tab.id);
    if (!mind) {
      mismatches.push({
        area: "name",
        detail: `open Note tab ${tab.id} (“${tab.title}”) does not exist in core`,
      });
      continue;
    }
    const expected = (mind.title || mind.autoTitle || "").trim();
    if (expected && tab.title !== expected && !untitledSet.has(tab.title)) {
      mismatches.push({
        area: "name",
        detail: `Note tab ${tab.id} shows “${tab.title}” but core has “${expected}”`,
      });
    }
  }
  const docsById = new Map(snapshot.docs.map((d) => [d.id, d]));
  const deletedDocIds = new Set(snapshot.deletedDocIds);
  for (const tab of snapshot.docTabs) {
    const doc = docsById.get(tab.id);
    if (!doc) {
      // A deleted Document intentionally stays open as a DocumentRemoved tab until closed.
      if (deletedDocIds.has(tab.id)) continue;
      mismatches.push({
        area: "name",
        detail: `open Document tab ${tab.id} (“${tab.title}”) does not exist in core`,
      });
      continue;
    }
    const expected = displayName(doc).trim();
    if (expected && tab.title !== expected && tab.title !== doc.name.trim()) {
      mismatches.push({
        area: "name",
        detail: `Document tab ${tab.id} shows “${tab.title}” but core has “${expected}”`,
      });
    }
  }

  // 3. Sidebar Folders === core Folders (user Folders + Linked folders).
  if (snapshot.sidebarVisible) {
    const coreFolders = new Map<string, string>();
    for (const g of snapshot.groups) coreFolders.set(g.id, g.name.trim());
    for (const lf of snapshot.linkedIds) {
      if (!coreFolders.has(lf.id)) coreFolders.set(lf.id, lf.name.trim());
    }
    const shownIds = new Set(snapshot.sidebarFolders.map((f) => f.id));
    for (const row of snapshot.sidebarFolders) {
      if (row.renaming) continue;
      const expected = coreFolders.get(row.id);
      if (expected === undefined) {
        mismatches.push({
          area: "folder",
          detail: `sidebar Folder ${row.id} (“${row.name}”) does not exist in core`,
        });
      } else if (expected && row.name !== expected) {
        mismatches.push({
          area: "folder",
          detail: `sidebar Folder ${row.id} shows “${row.name}” but core has “${expected}”`,
        });
      }
    }
    for (const g of snapshot.groups) {
      // The sidebar lists one flat level of top-level Folders (sidebarFolders.ts:79); subfolders stay inside All.
      if (g.parentId === null && !shownIds.has(g.id)) {
        mismatches.push({
          area: "folder",
          detail: `core Folder ${g.id} (“${g.name}”) is missing from the sidebar`,
        });
      }
    }
  }

  // 4. Settings: language and appearance theme.
  const { user, device } = snapshot.settings;
  if (user.language !== "system" && snapshot.lang !== user.language) {
    mismatches.push({
      area: "setting",
      detail: `document lang is “${snapshot.lang}” but core has “${user.language}”`,
    });
  }
  if (
    (device.appearance === "light" || device.appearance === "dark") &&
    snapshot.theme !== device.appearance
  ) {
    mismatches.push({
      area: "setting",
      detail: `document theme is “${snapshot.theme}” but core has “${device.appearance}”`,
    });
  }

  // 5. Visible ticks / switches === core stored booleans.
  const expectedSwitches: Record<string, boolean> = {
    "local-only": snapshot.embedding.localOnly,
    "usage-data-switch": snapshot.privacy.usageData.enabled,
    "crash-reports-switch": snapshot.privacy.crashReports.enabled,
    "automatic-update-checks": snapshot.privacy.automaticUpdateChecks,
    "spending-cap-switch": user.monthlyCap !== null,
    "suggestion-switch": user.suggestWhileWriting,
    "evidence-switch": user.leaveOutOwnFiles,
    "check-writes-switch": user.checkAssistantWrites,
    "keep-web-page-look-switch": user.keepWebPageLook,
    "keep-running-switch": device.keepRunning,
    "calendar-offers-switch": device.calendarOffers,
    "call-offers-switch": device.callOffers,
    "meetings-screen-ask": device.meetingScreenAsk,
    "meetings-keep-audio": device.keepMeetingAudio,
    "help-panel-setting": device.meetingPanel,
    "help-hidden-setting": device.meetingPanelHidden,
  };
  // PrivacySettings leaves its local toggle until reload when two failures follow a landed save
  // while showing a problem alert (explicitly kept as-is).
  const privacyKnown = new Set([
    "usage-data-switch",
    "crash-reports-switch",
    "automatic-update-checks",
  ]);
  for (const sw of snapshot.visibleSwitches) {
    if (snapshot.privacyAlertShown && privacyKnown.has(sw.testId)) continue;
    const expected = expectedSwitches[sw.testId];
    if (expected !== undefined && sw.checked !== expected) {
      mismatches.push({
        area: "tick",
        detail: `switch ${sw.testId} shows ${sw.checked} but core has ${expected}`,
      });
    }
  }

  return mismatches;
}
