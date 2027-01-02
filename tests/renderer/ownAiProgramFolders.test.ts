/**
 * Settings › AI Folders controls on switched-on CLI programs (built-in and "Another program…"):
 * - shows the shared Reads line and Folders… button under the consent line when switched on;
 * - opens AgentShareChoice and calls updateAgent with the chosen Folder ids (EN and zh-CN);
 * - shows the Reads line and Folders… button once (not twice) when also set up from outside.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type AgentClient,
  type AgentPairing,
  type AgentSettings,
  ALL_SHARED_ID,
  type LibraryGroup,
} from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const updateAgent = vi.fn();
const bridge = {
  on: () => () => undefined,
  getAgents: async () => ({ pairings: [] }),
  updateAgent,
  getSecretStorage: async () => ({
    protection: "os" as const,
    plainTextAccepted: false,
    canSave: true,
  }),
  agentNeedsRepair: async () => false,
  previewAgentSetup: async () => null,
};
const methods = new Proxy(bridge, {
  get: (each, name) =>
    name in each ? each[name as keyof typeof each] : () => Promise.resolve(undefined),
});
Object.assign(view, { incarnamind: methods, incarnamindFiles: methods });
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
  IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
vi.stubGlobal("navigator", { userAgent: "node" });
Object.assign(view.HTMLElement.prototype, { scrollIntoView: () => undefined });

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAppStore } = await import("../../src/renderer/src/store");
const yourAiPath = "../../src/renderer/src/components/agents/YourAiSection.tsx";
const { YourAiSection } = (await import(yourAiPath)) as {
  YourAiSection: ComponentType<{
    settings: AgentSettings | null;
    failed: boolean;
    clients: readonly AgentClient[] | null;
    clientsFailed: boolean;
    switchShown: boolean;
    setSettings(settings: AgentSettings): void;
    retry(): void;
  }>;
};

const CLAUDE: AgentClient = {
  id: "claude-code",
  name: "Claude Code",
  otherNames: [],
  chat: false,
  installed: true,
  setup: "file",
  skillPath: "~/.agents/skills/incarnamind/SKILL.md",
  noteConversation: true,
  noteConversationReady: true,
  installUrl: "https://code.claude.com/docs/en/setup",
};

const FOLDERS: LibraryGroup[] = [
  {
    id: "alpha",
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
    id: "beta",
    name: "Matter Beta",
    description: "",
    parentId: null,
    keepInside: true,
    countsOwnFiles: false,
    boundFolderId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const CLAUDE_PAIRING: AgentPairing = {
  id: "p-claude",
  client: "claude-code",
  name: "Claude Code",
  folderIds: [ALL_SHARED_ID],
  propose: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

const CUSTOM_PAIRING: AgentPairing = {
  id: "p-custom",
  client: "custom-acp",
  name: "MyTool",
  folderIds: [ALL_SHARED_ID],
  propose: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
};

let roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  updateAgent.mockReset();
  updateAgent.mockImplementation(async (id: string, input: { folderIds?: string[] }) => ({
    ...CLAUDE_PAIRING,
    id,
    folderIds: input.folderIds ?? [ALL_SHARED_ID],
  }));
  roots = [];
});

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  page.body.innerHTML = "";
});

async function mount(
  settings: AgentSettings,
  language: "en" | "zh-CN" = "en",
  groups: readonly LibraryGroup[] = FOLDERS,
) {
  useAppStore.setState({
    chatReadiness: { ready: false, reason: "no-provider" },
    connectorsOn: false,
    settings: { language, user: {}, device: {} },
    library: { groups: [...groups], assignments: [], tags: [], tagAssignments: [] },
    documents: [],
  } as never);
  const container = page.createElement("div", {});
  page.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => {
    root.render(
      createElement(YourAiSection, {
        settings,
        failed: false,
        clients: [CLAUDE],
        clientsFailed: false,
        switchShown: false,
        setSettings: () => undefined,
        retry: () => undefined,
      }),
    );
  });
  return container as unknown as HTMLElement;
}

describe("Settings › AI switched-on program Folders control", () => {
  for (const [language, readsAll, readsAllWalled, foldersLabel] of [
    [
      "en",
      "Reads all your Documents and notes, and what you add later",
      "Reads all your Documents and notes, and what you add later. A Folder that keeps its work inside it is shared only on its own.",
      "Folders…",
    ],
    [
      "zh-CN",
      "可读取你的全部文档和笔记，包括以后添加的",
      "可读取你的全部文档和笔记，包括以后添加的。只在本文件夹内工作的文件夹只能单独共享。",
      "文件夹…",
    ],
  ] as const) {
    test(`ticked-only program says kept-inside Folders stay separate when on all, shows plain all without walled Folders, and updates Folders (${language})`, async () => {
      const openOnly: LibraryGroup[] = [
        {
          id: "open",
          name: "Open",
          description: "",
          parentId: null,
          keepInside: false,
          countsOwnFiles: false,
          boundFolderId: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ];
      const plainContainer = await mount(
        {
          enabled: false,
          paused: null,
          pairings: [CLAUDE_PAIRING],
          skills: [],
          skillsOutOfDate: [],
          awaitingInstall: [],
          shimsOutOfDate: [],
          hostedEnabled: ["claude-code"],
          tickedOnly: [CLAUDE_PAIRING.id],
          customAcpCommand: null,
        },
        language,
        openOnly,
      );
      const plainRow = plainContainer.querySelector(
        '[data-testid="agent-program"][data-client="claude-code"]',
      ) as HTMLElement;
      expect(plainRow.querySelector('[data-testid="agent-pairing-reads"]')?.textContent).toBe(
        readsAll,
      );

      const container = await mount(
        {
          enabled: false,
          paused: null,
          pairings: [CLAUDE_PAIRING],
          skills: [],
          skillsOutOfDate: [],
          awaitingInstall: [],
          shimsOutOfDate: [],
          hostedEnabled: ["claude-code"],
          tickedOnly: [CLAUDE_PAIRING.id],
          customAcpCommand: null,
        },
        language,
        FOLDERS,
      );
      const row = container.querySelector(
        '[data-testid="agent-program"][data-client="claude-code"]',
      ) as HTMLElement;
      expect(row.querySelector('[data-testid="agent-pairing-reads"]')?.textContent).toBe(
        readsAllWalled,
      );
      const foldersBtn = row.querySelector('[data-testid="agent-folders"]') as HTMLButtonElement;
      expect(foldersBtn.textContent).toBe(foldersLabel);

      await act(async () => foldersBtn.click());
      const picker = row.querySelector('[data-testid="agent-pairing-folders"]') as HTMLElement;
      expect(picker).not.toBeNull();
      const chooseFolders = picker.querySelector(
        '[data-testid="agent-share-folders"]',
      ) as HTMLInputElement;
      await act(async () => chooseFolders.click());

      const alphaRow = [...picker.querySelectorAll('[data-testid="agent-folder-row"]')].find((el) =>
        el.textContent?.includes("Matter Alpha"),
      ) as HTMLElement;
      const alphaCheck = alphaRow.querySelector('[data-testid="agent-folder"]') as HTMLInputElement;
      await act(async () => {
        alphaCheck.checked = true;
        alphaCheck.dispatchEvent(new view.Event("click", { bubbles: true }));
      });
      expect(updateAgent).toHaveBeenLastCalledWith(
        CLAUDE_PAIRING.id,
        expect.objectContaining({ folderIds: expect.arrayContaining(["alpha"]) }),
      );
      expect(row.querySelector('[data-testid="agent-pairing-reads"]')?.textContent).toContain(
        "Matter Alpha",
      );
    });
  }

  test("program both switched on and externally set up shows Reads and Folders… only once", async () => {
    const container = await mount({
      enabled: true,
      paused: null,
      pairings: [CLAUDE_PAIRING],
      skills: [CLAUDE_PAIRING.id],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: ["claude-code"],
      tickedOnly: [],
      customAcpCommand: null,
    });
    const row = container.querySelector(
      '[data-testid="agent-program"][data-client="claude-code"]',
    ) as HTMLElement;
    expect(row.querySelectorAll('[data-testid="agent-pairing-reads"]')).toHaveLength(1);
    expect(row.querySelectorAll('[data-testid="agent-folders"]')).toHaveLength(1);
    // The external pairing starts folded; expanding it shows the pairing card without duplicating Folders…
    const toggle = row.querySelector('[data-testid="agent-external-toggle"]') as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector('[data-testid="agent-pairing"]')).toBeNull();
    await act(async () => {
      toggle.click();
    });
    expect(row.querySelector('[data-testid="agent-pairing"]')).not.toBeNull();
    expect(row.querySelectorAll('[data-testid="agent-pairing-reads"]')).toHaveLength(1);
    expect(row.querySelectorAll('[data-testid="agent-folders"]')).toHaveLength(1);
  });

  test("unticking Not in a Folder keeps its row visible under the pointer while the picker stays open", async () => {
    useAppStore.setState({
      chatReadiness: { ready: false, reason: "no-provider" },
      connectorsOn: false,
      settings: { language: "en", user: {}, device: {} },
      library: {
        groups: FOLDERS,
        assignments: [{ documentId: "doc-alpha", groupId: "alpha" }],
        tags: [],
        tagAssignments: [],
      },
      documents: [{ id: "doc-alpha", name: "Exhibit A", kind: "pdf", status: "ready" }],
    } as never);
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        createElement(YourAiSection, {
          settings: {
            enabled: false,
            paused: null,
            pairings: [CLAUDE_PAIRING],
            skills: [],
            skillsOutOfDate: [],
            awaitingInstall: [],
            shimsOutOfDate: [],
            hostedEnabled: ["claude-code"],
            tickedOnly: [CLAUDE_PAIRING.id],
            customAcpCommand: null,
          },
          failed: false,
          clients: [CLAUDE],
          clientsFailed: false,
          switchShown: false,
          setSettings: () => undefined,
          retry: () => undefined,
        }),
      );
    });
    const host = container as unknown as HTMLElement;
    const row = host.querySelector(
      '[data-testid="agent-program"][data-client="claude-code"]',
    ) as HTMLElement;
    await act(async () => {
      (row.querySelector('[data-testid="agent-folders"]') as HTMLButtonElement).click();
    });
    const picker = row.querySelector('[data-testid="agent-pairing-folders"]') as HTMLElement;
    await act(async () => {
      (picker.querySelector('[data-testid="agent-share-folders"]') as HTMLInputElement).click();
    });
    const findUnsorted = () =>
      [...picker.querySelectorAll('[data-testid="agent-folder-row"]')].find((el) =>
        el.textContent?.includes("Not in a Folder"),
      );
    const unsortedRow = findUnsorted() as HTMLElement;
    expect(unsortedRow).toBeDefined();
    const unsortedCheck = unsortedRow.querySelector(
      '[data-testid="agent-folder"]',
    ) as HTMLInputElement;
    expect(unsortedCheck.checked).toBe(true);
    await act(async () => {
      unsortedCheck.checked = false;
      unsortedCheck.dispatchEvent(new view.Event("click", { bubbles: true }));
    });
    const stillThere = findUnsorted();
    expect(stillThere).toBeDefined();
    const stillBox = stillThere?.querySelector(
      '[data-testid="agent-folder"]',
    ) as HTMLInputElement | null;
    expect(stillBox?.checked).toBe(false);
  });

  test("Another program… shows Reads line and Folders… when configured and switched on", async () => {
    const container = await mount({
      enabled: false,
      paused: null,
      pairings: [CUSTOM_PAIRING],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: ["custom-acp"],
      tickedOnly: [CUSTOM_PAIRING.id],
      customAcpCommand: "mytool acp",
    });
    const row = container.querySelector('[data-testid="custom-acp-row"]') as HTMLElement;
    expect(row.querySelector('[data-testid="agent-pairing-reads"]')?.textContent).toBe(
      "Reads all your Documents and notes, and what you add later. A Folder that keeps its work inside it is shared only on its own.",
    );
    const foldersBtn = row.querySelector('[data-testid="agent-folders"]') as HTMLButtonElement;
    expect(foldersBtn).not.toBeNull();
    await act(async () => foldersBtn.click());
    expect(row.querySelector('[data-testid="agent-pairing-folders"]')).not.toBeNull();
  });
});
