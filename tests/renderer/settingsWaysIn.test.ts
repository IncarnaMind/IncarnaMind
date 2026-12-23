/**
 * Where each way into Settings › AI lands (#3645). Your AI leads the page, so a way that sets up or
 * fixes a model asks for the model ("model": the quiet row with none set up, What each job uses with
 * one), a way to the User's own AI opens the page at its top, and a link to the Agents page, which
 * is gone, lands on AI.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { DOMParser } from "linkedom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChatReadiness, ProviderErrorKind } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
const view = page.defaultView;
const methods = new Proxy(
  { on: () => () => undefined },
  {
    get: (each, name) =>
      name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
  },
);
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
for (const [name, value] of Object.entries({
  document: page,
  window: view,
  HTMLElement: view.HTMLElement,
  requestAnimationFrame: () => 0,
})) {
  vi.stubGlobal(name, value);
}
vi.stubGlobal("navigator", { userAgent: "node" });

const { useAppStore } = await import("../../src/renderer/src/store");
const { fixAction } = await import("../../src/renderer/src/fixAction");
const { ANSWER_PROBLEMS } = await import("../../src/renderer/src/problems");
const { yoursWordsOf } = await import("../../src/shared/commands");
// Loaded by path, as the other component tests are: the node typecheck reads no JSX.
const readinessPath = "../../src/renderer/src/components/providers/ChatReadinessNotice.tsx";
const {
  readinessAction,
}: {
  readinessAction(
    readiness: Extract<ChatReadiness, { ready: false }>,
    t: (key: string) => string,
    openSettings: (page: string, at?: string) => void,
    label: string,
  ): { onClick(): void };
} = await import(readinessPath);

const t = (key: string) => key;

beforeEach(() => {
  useAppStore.setState({ settingsOpen: false, settingsPage: "general", settingsAt: null });
});

describe("a link to the Agents page", () => {
  test("opens AI at its top, where Your AI is", () => {
    useAppStore.getState().openSettings("agents" as never);
    expect(useAppStore.getState().settingsPage).toBe("ai");
    expect(useAppStore.getState().settingsAt).toBeNull();
    useAppStore.getState().showSettingsPage("agents" as never);
    expect(useAppStore.getState().settingsPage).toBe("ai");
  });
});

describe("a way that sets up or fixes a model", () => {
  test("every Answer problem whose fix is choosing a model opens the model", () => {
    const opened: unknown[][] = [];
    for (const [kind, problem] of Object.entries(ANSWER_PROBLEMS)) {
      // A refused key opens its own provider's page instead (`useKeyRefusals`).
      if (kind === "auth" || problem.fix.kind !== "settings") continue;
      const action = fixAction(
        problem.fix,
        {
          kind: kind as ProviderErrorKind,
          providerId: "anthropic",
          modelId: "claude-haiku-5-5",
          failedAt: null,
          onOpenSettings: (...args) => opened.push([kind, ...args]),
        },
        t as never,
      );
      action?.onClick();
    }
    expect(opened).toEqual([
      ["api-key-unreadable", "ai", "model"],
      ["model", "ai", "model"],
      ["consent-declined", "privacy", undefined],
      ["data-retention", "ai", "model"],
      ["refused", "ai", "model"],
      ["out-of-credit", "ai", "model"],
      ["region", "ai", "model"],
      ["window-too-small", "ai", "model"],
      ["cut-short-small-window", "ai", "model"],
      ["cost-cap", "ai", "spending-cap"],
      ["blocked", "ai", "model"],
    ]);
  });

  test("the assistant's “your keys” and a readiness to fix open it; with none set up, the page's top, where the User's AI connects (#3767)", () => {
    expect(yoursWordsOf("keys").opens).toEqual({ settings: "ai", at: "model" });
    expect(yoursWordsOf("spending").opens).toEqual({ settings: "ai", at: "spending-cap" });

    const readiness = (reason: string) =>
      ({ ready: false, reason }) as Extract<ChatReadiness, { ready: false }>;
    for (const [reason, landing] of [
      ["no-provider", ["ai"]],
      ["missing-api-key", ["ai", "model"]],
      ["consent-declined", ["privacy", undefined]],
    ] as const) {
      const seen: unknown[][] = [];
      readinessAction(readiness(reason), t, (...args) => seen.push(args), "Set up").onClick();
      expect(seen, reason).toEqual([landing]);
    }
  });
});

describe("every place that opens Settings › AI with no spot named", () => {
  const source = join(__dirname, "../../src/renderer/src");
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(folder, entry.name))
        : /\.tsx?$/.test(entry.name)
          ? [join(folder, entry.name)]
          : [],
    );
  const naming = (pattern: RegExp) =>
    files(source)
      .filter((file) => pattern.test(readFileSync(file, "utf8")))
      .map((file) => relative(source, file).split(sep).join("/"))
      .sort();

  test("is a way to the User's own AI, which leads the page, so a new one has to say where it goes", () => {
    expect(naming(/(openSettings|showSettingsPage|showPage)\(\s*["']ai["']\s*\)/)).toEqual([
      // Library/Viewer/Claim-card asks with no AI connected or paused: Connect your AI / Settings › AI (#4255, #4275).
      "askScopeReach.ts",
      // One-press Claude Code install from empty states and ⌘K (#3638).
      "claudeCodeInstall.ts",
      // ⌘J with no AI app connected and no model leads to Connect your AI (#3819).
      "commands/assistant.ts",
      "commands/settings.ts",
      // The example's line, with no AI app connected and no model: Connect (#3791).
      "components/ExampleLine.tsx",
      // A meeting's Fill-in line with no AI connected: Connect your AI.
      "components/MeetingFillLine.tsx",
      // A Note's foot or Home's foot with no AI connected or AI paused: Connect your AI / Settings › AI (#3764, #4292).
      "components/NoAiLine.tsx",
      // Home's input with no AI app connected, or none that reads a new note: Connect, Settings › AI (#3791).
      "components/home/HomeAsk.tsx",
      // A meeting's notes and its summary, when the agent can't read what they need.
      "components/meetings/HelpSettings.tsx",
      "components/meetings/MeetingAgentNotes.tsx",
      // A meeting's brief with no model and no AI: Connect your AI (#3767).
      "components/meetings/MeetingBrief.tsx",
      "components/meetings/MeetingNotesAgentSetting.tsx",
      "components/meetings/MeetingSummaryProblem.tsx",
      "components/meetings/MeetingSummarySetting.tsx",
      // Quiet out-of-reach Search scope line in a Note's ask box: Settings › AI (#4292).
      "components/noteAsk/NoteAskInput.tsx",
      // A Note conversation hit its AI plan or API key limit: Change in Settings › AI.
      "components/noteAsk/NoteAskPill.tsx",
      // A Note's foot or check card with no AI of theirs that reads it: Move to… / Settings › AI (#3536) or Connect your AI (#3764).
      "components/noteAsk/NoteCantReadLine.tsx",
      // A reply's Check button with no connected AI reachable: Settings › AI (#3889).
      "components/noteAsk/ReplyCheckButton.tsx",
      // Empty-state "Connect your AI" beside Install Claude Code (#3638).
      "components/providers/ChatReadinessNotice.tsx",
      // A sentence's own-AI check hit missing, unavailable, or beyond-reach Folders: Settings › AI (#4265).
      "editor/ClaimOwnAiStatus.tsx",
      // A check card with no AI connected, a Note's or a file's: Connect your AI (#3638, #4956).
      "editor/ConnectAiLine.tsx",
      // A refused key: the page then opens that provider's own page.
      "fixFirst.ts",
      "keyRefusals.ts",
      // An account without Claude Code, or a network that stops it: Use another app (#5055).
      "useClaudeCodeFix.ts",
      // A file's, a Canvas's or a reply's Check with no connected AI reachable: Settings › AI (#4170).
      "viewer/useItemCardProblem.tsx",
    ]);
  });

  test("and nothing names the Agents page", () => {
    expect(naming(/(openSettings|showSettingsPage|showPage)\(\s*["']agents["']/)).toEqual([]);
  });
});
