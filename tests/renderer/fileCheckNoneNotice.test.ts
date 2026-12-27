/**
 * File and Canvas Check none-notice tests: verifies `fileNoneOutcome` + `fileCheckProblem` use
 * `decideNoneNotice` in English and Simplified Chinese for kept-inside Documents, unshared
 * Documents, walled Canvases, Local mode, consent taken back, unavailable programs, and only say
 * Connect when no AI is connected at all.
 */
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentPairing,
  type AgentSettings,
  ALL_SHARED_ID,
  type LibraryGroup,
} from "../../src/core/api";
import { translate } from "../../src/shared/i18n";

const listAgentsToAsk = vi.fn<() => Promise<AgentPairing[]>>();
const listNoteAgents = vi.fn<() => Promise<AgentPairing[]>>();
const getAgents = vi.fn<() => Promise<AgentSettings>>();

vi.stubGlobal("window", {
  incarnamind: new Proxy(
    {
      on: () => () => undefined,
      listAgentsToAsk,
      listNoteAgents,
      getAgents,
    },
    {
      get: (target, name) =>
        name in target ? target[name as keyof typeof target] : () => Promise.resolve(undefined),
    },
  ),
});

const { useAppStore } = await import("../../src/renderer/src/store");
const { useCanvases } = await import("../../src/renderer/src/canvases");
const { fileNoneOutcome } = await import("../../src/renderer/src/itemNoneNotice");
const { fileCheckProblem } = await import("../../src/renderer/src/viewer/fileCheckProblem");

const CLAUDE: AgentPairing = {
  id: "p-claude",
  client: "claude-code",
  name: "Claude Code",
  folderIds: [ALL_SHARED_ID],
  propose: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

const GROUPS: LibraryGroup[] = [
  {
    id: "walled",
    name: "Matter Alpha",
    description: "",
    parentId: null,
    keepInside: true,
    countsOwnFiles: false,
    boundFolderId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "open",
    name: "Open Folder",
    description: "",
    parentId: null,
    keepInside: false,
    countsOwnFiles: false,
    boundFolderId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

function settingsWith(overrides: Partial<AgentSettings> = {}): AgentSettings {
  return {
    enabled: false,
    paused: null,
    pairings: [CLAUDE],
    skills: [],
    skillsOutOfDate: [],
    awaitingInstall: [],
    shimsOutOfDate: [],
    hostedEnabled: ["claude-code"],
    tickedOnly: [CLAUDE.id],
    ...overrides,
  };
}

beforeEach(() => {
  listAgentsToAsk.mockReset();
  listNoteAgents.mockReset();
  getAgents.mockReset();
  useAppStore.setState({
    library: {
      groups: GROUPS,
      assignments: [
        { documentId: "doc-walled", groupId: "walled" },
        { documentId: "doc-open", groupId: "open" },
      ],
      tags: [],
      tagAssignments: [],
    },
  } as never);
  useCanvases.setState({
    canvases: [
      {
        id: "canvas-walled",
        title: "Alpha Board",
        folderId: "walled",
        agent: "Claude Code",
        version: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    loaded: true,
  });
});

describe("file and Canvas Check none-notice uses decideNoneNotice in EN and zh-CN", () => {
  for (const language of ["en", "zh-CN"] as const) {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);

    test(`kept-inside Document with AI on all says Folder keeps work inside (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([CLAUDE]);
      listNoteAgents.mockResolvedValue([CLAUDE]);
      getAgents.mockResolvedValue(settingsWith());

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-walled" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.cantReadDocument.walled.one", { agent: "Claude Code" }),
        next: "settings",
        settingsPage: "ai",
        actionLabel: t("meetings.notesAgent.settings"),
      });
    });

    test(`Document not given to AI says wasn't given (${language})`, async () => {
      const scoped = { ...CLAUDE, folderIds: ["other"] };
      listAgentsToAsk.mockResolvedValue([scoped]);
      listNoteAgents.mockResolvedValue([scoped]);
      getAgents.mockResolvedValue(settingsWith({ pairings: [scoped] }));

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-open" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.cantReadDocument.one", { agent: "Claude Code" }),
        next: "settings",
        settingsPage: "ai",
        actionLabel: t("meetings.notesAgent.settings"),
      });
    });

    test(`Canvas inside a kept-inside Folder says Folder keeps work inside (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([CLAUDE]);
      listNoteAgents.mockResolvedValue([CLAUDE]);
      getAgents.mockResolvedValue(settingsWith());

      const outcome = await fileNoneOutcome({
        kind: "canvas",
        canvasId: "canvas-walled",
        version: 1,
      });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.cantReadFolder.walled.one", { agent: "Claude Code" }),
        next: "settings",
        settingsPage: "ai",
        actionLabel: t("meetings.notesAgent.settings"),
      });
    });

    test(`Local mode on names Local mode and opens Privacy settings (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([]);
      listNoteAgents.mockResolvedValue([]);
      getAgents.mockResolvedValue(settingsWith({ paused: "local-mode" }));

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-open" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.paused.localMode"),
        next: "settings",
        settingsPage: "privacy",
        actionLabel: t("noteAsk.settingsPrivacy"),
      });
    });

    test(`consent taken back names the AI paused and opens Privacy settings (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([]);
      listNoteAgents.mockResolvedValue([]);
      getAgents.mockResolvedValue(
        settingsWith({ consentTakenBack: [CLAUDE.id], hostedEnabled: [] }),
      );

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-open" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.paused.consent.one", { agent: "Claude Code" }),
        next: "settings",
        settingsPage: "privacy",
        actionLabel: t("noteAsk.allowInPrivacy"),
      });
    });

    test(`program not found on this computer names unavailable and opens Settings AI (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([]);
      listNoteAgents.mockResolvedValue([]);
      getAgents.mockResolvedValue(settingsWith({ hostedEnabled: [] }));

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-open" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("noteAsk.paused.unavailable.one", { agent: "Claude Code" }),
        next: "settings",
        settingsPage: "ai",
        actionLabel: t("meetings.notesAgent.settings"),
      });
    });

    test(`no AI connected at all says Connect (${language})`, async () => {
      listAgentsToAsk.mockResolvedValue([]);
      listNoteAgents.mockResolvedValue([]);
      getAgents.mockResolvedValue(
        settingsWith({ pairings: [], hostedEnabled: [], tickedOnly: [] }),
      );

      const outcome = await fileNoneOutcome({ kind: "file", documentId: "doc-open" });
      expect(outcome).toEqual({ kind: "not-asked", reason: "not-ready" });
      const problem = fileCheckProblem(outcome, t, language);
      expect(problem).toEqual({
        words: t("checks.problem.no-provider"),
        next: "connect",
      });
    });
  }
});
