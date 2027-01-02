/**
 * Settings › AI found/not-found command-line AI programs UI: tick to use (with one-line consent
 * text), optional expandable external setup, not-found install links, and Refresh, in EN and zh-CN.
 */
import { DOMParser } from "linkedom";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentClient, AgentPairing, AgentSettings } from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const setOwnAiProgram = vi.fn();
const listAgentClients = vi.fn(async (_options?: { refresh?: boolean }) => [] as AgentClient[]);
const listAgentsToAsk = vi.fn(
  async (_mindId: string | null, _docId?: string) => [] as AgentPairing[],
);
const listNoteAgents = vi.fn(async (_mindId: string | null) => [] as AgentPairing[]);
const ownAiRunsHere = vi.fn(async () => ["claude-code", "codex", "kimi-code"] as string[]);
const bridge = {
  on: () => () => undefined,
  getAgents: async () => ({
    enabled: false,
    paused: null,
    pairings: [] as AgentPairing[],
    skills: [],
    skillsOutOfDate: [],
    awaitingInstall: [],
    shimsOutOfDate: [],
    hostedEnabled: [],
    tickedOnly: [],
  }),
  listAgentClients,
  setOwnAiProgram,
  listAgentsToAsk,
  listNoteAgents,
  ownAiRunsHere,
  listApprovalRequests: async () => [],
  listUserQuestions: async () => [],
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
const { agentsToAsk, preloadAgentsToAsk } = await import("../../src/renderer/src/askYourAi");
const { backgroundAgentNow } = await import("../../src/renderer/src/ownAiInNote");
const yourAiPath = "../../src/renderer/src/components/agents/YourAiSection.tsx";
const {
  YourAiSection,
  useAgentsRead,
}: {
  YourAiSection: ComponentType<{
    settings: AgentSettings | null;
    failed: boolean;
    clients: readonly AgentClient[] | null;
    clientsFailed: boolean;
    switchShown: boolean;
    setSettings(settings: AgentSettings): void;
    retry(): void;
    refreshing?: boolean;
    refreshClients?(): void;
  }>;
  useAgentsRead(): {
    refreshClients?: () => void;
  };
} = await import(yourAiPath);

const CLIENTS: AgentClient[] = [
  {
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
  },
  {
    id: "opencode",
    name: "OpenCode",
    otherNames: [],
    chat: false,
    installed: true,
    setup: "command",
    skillPath: "~/.agents/skills/incarnamind/SKILL.md",
    noteConversation: true,
    noteConversationReady: true,
    installUrl: "https://opencode.ai/docs/",
  },
  {
    id: "codex",
    name: "ChatGPT",
    otherNames: ["Codex"],
    chat: true,
    installed: false,
    setup: "file",
    skillPath: "~/.agents/skills/incarnamind/SKILL.md",
    noteConversation: true,
    noteConversationReady: false,
    installUrl: "https://chatgpt.com/download/",
  },
];

let roots: ReturnType<typeof createRoot>[] = [];

beforeEach(() => {
  setOwnAiProgram.mockReset();
  roots = [];
});

afterEach(async () => {
  for (const root of roots) {
    await act(async () => root.unmount());
  }
  page.body.innerHTML = "";
});

async function renderSection(
  settings: AgentSettings,
  language: "en" | "zh-CN" = "en",
  refreshClients = vi.fn(),
) {
  useAppStore.setState({
    chatReadiness: { ready: false, reason: "no-provider" },
    connectorsOn: false,
    settings: { language, user: {}, device: {} },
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
        clients: CLIENTS,
        clientsFailed: false,
        switchShown: false,
        setSettings: () => undefined,
        retry: () => undefined,
        refreshClients,
      }),
    );
  });
  return { container: container as unknown as HTMLElement, refreshClients };
}

describe("OwnAiProgramsSection in Settings › AI", () => {
  // protects=found programs render with one tick and their one-line consent text, ticked programs reveal the optional external step, missing programs show install links, and Refresh re-probes without restart; fails_when=consent text is missing, ticking doesn't call setOwnAiProgram, or not-found programs lack install links
  test("renders found programs with one tick, optional external disclosure, not-found install links, and Chinese copy", async () => {
    const claudePairing: AgentPairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: ["all"],
      client: "claude-code",
      propose: true,
      lastUsedAt: null,
      createdAt: "2026-12-04T00:00:00.000Z",
    };
    const settings: AgentSettings = {
      enabled: true,
      paused: null,
      pairings: [claudePairing],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: ["claude-code"],
      tickedOnly: ["p-claude"],
    };
    setOwnAiProgram.mockResolvedValue({
      ...settings,
      hostedEnabled: ["claude-code", "opencode"],
    });

    const { container, refreshClients } = await renderSection(settings, "en");
    const foundRows = container.querySelectorAll('[data-testid="agent-program"]');
    expect(foundRows).toHaveLength(2);
    expect(foundRows[0]?.getAttribute("data-client")).toBe("claude-code");
    expect(foundRows[0]?.getAttribute("data-ticked")).toBe("true");
    expect(foundRows[0]?.textContent).toContain(
      "Checks and note requests run Claude Code in the background",
    );
    expect(foundRows[1]?.getAttribute("data-client")).toBe("opencode");
    expect(foundRows[1]?.getAttribute("data-ticked")).toBe("false");

    // Optional step starts collapsed for ticked-only program and opens on click.
    expect(container.querySelector('[data-testid="agent-external-panel"]')).toBeNull();
    const externalToggle = foundRows[0]?.querySelector('[data-testid="agent-external-toggle"]') as
      | (Element & { click(): void })
      | null;
    expect(externalToggle?.textContent).toContain("Also use IncarnaMind from Claude Code itself");
    await act(async () => externalToggle?.click());
    expect(container.querySelector('[data-testid="agent-external-setup"]')?.textContent).toContain(
      "Set up in Claude Code…",
    );

    // Ticking unticked OpenCode calls core.setOwnAiProgram("opencode", true).
    const opencodeSwitch = foundRows[1]?.querySelector('[data-testid="agent-program-toggle"]') as
      | (Element & { click(): void })
      | null;
    await act(async () => opencodeSwitch?.click());
    expect(setOwnAiProgram).toHaveBeenCalledWith("opencode", true);

    // Not-found section shows Codex with install link.
    const missingRows = container.querySelectorAll('[data-testid="agent-program-missing"]');
    expect(missingRows).toHaveLength(1);
    expect(missingRows[0]?.textContent).toContain("Not found on this computer.");
    expect(
      missingRows[0]?.querySelector('[data-testid="agent-program-install"]')?.getAttribute("href"),
    ).toBe("https://chatgpt.com/download/");

    // Refresh button triggers re-scan.
    const refreshBtn = container.querySelector('[data-testid="agents-programs-refresh"]') as
      | (Element & { click(): void })
      | null;
    await act(async () => refreshBtn?.click());
    expect(refreshClients).toHaveBeenCalledTimes(1);

    // Chinese copy renders cleanly.
    const zh = await renderSection(settings, "zh-CN");
    expect(zh.container.textContent).toContain("本机已安装");
    expect(zh.container.textContent).toContain("也在 Claude Code 中直接使用 IncarnaMind");
    expect(zh.container.textContent).toContain("未在这台电脑上找到。");
  });

  // protects=externally configured CLI program starts folded with its "Set up" chip, opens on click, and opens automatically when broken or out of date or awaiting install; fails_when=a healthy external setup unfolds by default or an unhealthy one stays hidden
  test("externally set up program starts folded with Set up chip and opens automatically only when attention is needed", async () => {
    const claudePairing: AgentPairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: ["all"],
      client: "claude-code",
      propose: true,
      lastUsedAt: null,
      createdAt: "2026-12-04T00:00:00.000Z",
    };
    const healthy: AgentSettings = {
      enabled: true,
      paused: null,
      pairings: [claudePairing],
      skills: ["p-claude"],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: ["claude-code"],
      tickedOnly: [],
    };
    const { container } = await renderSection(healthy, "en");
    const row = container.querySelector('[data-testid="agent-program"][data-client="claude-code"]');
    expect(row?.textContent).toContain("Set up");
    expect(row?.querySelector('[data-testid="agent-external-panel"]')).toBeNull();
    const toggle = row?.querySelector('[data-testid="agent-external-toggle"]') as
      | (Element & { click(): void })
      | null;
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle?.click());
    expect(row?.querySelector('[data-testid="agent-external-panel"]')).not.toBeNull();

    for (const patch of [
      { skillsOutOfDate: ["p-claude"] },
      { shimsOutOfDate: ["p-claude"] },
      { awaitingInstall: ["p-claude"] },
    ]) {
      const attention = await renderSection({ ...healthy, ...patch }, "en");
      const attentionRow = attention.container.querySelector(
        '[data-testid="agent-program"][data-client="claude-code"]',
      );
      expect(attentionRow?.querySelector('[data-testid="agent-external-panel"]')).not.toBeNull();
    }
  });

  // protects=a legacy check-only Codex setup renders switch Off with "Used for checks" (EN) / "仅用于核对" (ZH); fails_when=legacy check-only Codex appears ticked on or omits its checks-only label
  test("renders legacy check-only Codex with switch Off and checks-only wording in EN and ZH (#4088 #5)", async () => {
    const codexPairing: AgentPairing = {
      id: "p-codex",
      name: "Codex",
      folderIds: ["all"],
      client: "codex",
      propose: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      lastUsedAt: null,
    };
    const settings: AgentSettings = {
      enabled: true,
      paused: null,
      pairings: [codexPairing],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: [],
      checksOnly: ["codex"],
      tickedOnly: [],
    };
    const clientsWithCodex = CLIENTS.map((c) =>
      c.id === "codex" ? { ...c, installed: true, noteConversationReady: true } : c,
    );
    const renderWith = async (language: "en" | "zh-CN") => {
      useAppStore.setState({
        chatReadiness: { ready: false, reason: "no-provider" },
        connectorsOn: false,
        settings: { language, user: {}, device: {} },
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
            clients: clientsWithCodex,
            clientsFailed: false,
            switchShown: false,
            setSettings: () => undefined,
            retry: () => undefined,
          }),
        );
      });
      return container as unknown as HTMLElement;
    };

    const enDom = await renderWith("en");
    const codexRowEn = enDom.querySelector('[data-testid="agent-program"][data-client="codex"]');
    expect(codexRowEn?.getAttribute("data-ticked")).toBe("false");
    expect(codexRowEn?.textContent).toContain("Used for checks");

    const zhDom = await renderWith("zh-CN");
    const codexRowZh = zhDom.querySelector('[data-testid="agent-program"][data-client="codex"]');
    expect(codexRowZh?.getAttribute("data-ticked")).toBe("false");
    expect(codexRowZh?.textContent).toContain("仅用于核对");
  });

  // protects=the Note composer picks its background agent from listNoteAgents (switched-on hosted selection) rather than passing an unticked external Codex from the outside list, and hosted-only Kimi stays out of Document Ask; fails_when=composer selects unticked Codex or Document Ask offers hosted-only Kimi
  test("Note composer uses hosted Note candidates instead of unticked external Codex and keeps hosted-only Kimi out of Document Ask (#4088 re-review #3/#4)", async () => {
    useAppStore.setState({
      chatReadiness: { ready: false, reason: "no-provider" },
      connectorsOn: false,
      settings: { language: "en", user: {}, device: {} },
    } as never);
    const claudePairing: AgentPairing = {
      id: "p-claude",
      name: "Claude Code",
      folderIds: ["all"],
      client: "claude-code",
      propose: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      lastUsedAt: null,
    };
    const untickedCodex: AgentPairing = {
      id: "p-codex",
      name: "Codex",
      folderIds: ["all"],
      client: "codex",
      propose: true,
      createdAt: "2026-12-02T00:00:00.000Z",
      lastUsedAt: null,
    };
    const kimiPairing: AgentPairing = {
      id: "p-kimi",
      name: "Kimi Code",
      folderIds: ["all"],
      client: "kimi-code",
      propose: true,
      createdAt: "2026-12-03T00:00:00.000Z",
      lastUsedAt: null,
    };

    listAgentsToAsk.mockResolvedValue([untickedCodex, claudePairing]);
    listNoteAgents.mockResolvedValue([claudePairing]);
    await preloadAgentsToAsk("mind-mixed");
    expect(backgroundAgentNow("mind-mixed")?.id).toBe("p-claude");

    listAgentsToAsk.mockResolvedValue([]);
    listNoteAgents.mockResolvedValue([kimiPairing]);
    ownAiRunsHere.mockResolvedValue([]);
    await preloadAgentsToAsk("mind-kimi");
    await preloadAgentsToAsk(null, "doc-1");
    expect(backgroundAgentNow("mind-kimi")?.id).toBe("p-kimi");
    expect(agentsToAsk(null, "doc-1")).toEqual([]);
  });

  // protects=Settings › AI with no CLI program installed still offers Refresh without duplicating Install rows, and Refresh asks core.listAgentClients({ refresh: true }) to re-read the login shell PATH; fails_when=Refresh is missing when zero programs are found or Refresh skips refresh:true
  test("shows Refresh when zero CLI programs are installed without duplicating Install rows, and passes refresh:true on click", async () => {
    const noneInstalled = CLIENTS.map((client) => ({
      ...client,
      installed: false,
      noteConversationReady: false,
    }));
    const emptySettings: AgentSettings = {
      enabled: false,
      paused: null,
      pairings: [],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: [],
      tickedOnly: [],
    };
    useAppStore.setState({
      chatReadiness: { ready: false, reason: "no-provider" },
      connectorsOn: false,
      settings: { language: "en", user: {}, device: {} },
    } as never);
    const refreshClients = vi.fn();
    const container = page.createElement("div", {});
    page.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        createElement(YourAiSection, {
          settings: emptySettings,
          failed: false,
          clients: noneInstalled,
          clientsFailed: false,
          switchShown: false,
          setSettings: () => undefined,
          retry: () => undefined,
          refreshClients,
        }),
      );
    });
    const refreshButtons = container.querySelectorAll('[data-testid="agents-programs-refresh"]');
    expect(refreshButtons).toHaveLength(1);
    expect(container.querySelector('[data-testid="agents-programs-missing"]')).toBeNull();
    await act(async () => (refreshButtons[0] as unknown as { click(): void }).click());
    expect(refreshClients).toHaveBeenCalledTimes(1);

    // useAgentsRead passes undefined on mount and { refresh: true } on explicit Refresh.
    listAgentClients.mockClear();
    listAgentClients.mockResolvedValue(noneInstalled);
    let triggerRefresh: (() => void) | undefined;
    function Reader() {
      triggerRefresh = useAgentsRead().refreshClients;
      return null;
    }
    const readerBox = page.createElement("div", {});
    page.body.append(readerBox);
    const readerRoot = createRoot(readerBox);
    roots.push(readerRoot);
    await act(async () => readerRoot.render(createElement(Reader)));
    expect(listAgentClients).toHaveBeenCalledWith(undefined);
    listAgentClients.mockClear();
    await act(async () => triggerRefresh?.());
    expect(listAgentClients).toHaveBeenCalledWith({ refresh: true });

    // Keep Refresh visible when zero CLI programs are found and Refresh failed (even when unlisted).
    const desktopPairing: AgentPairing = {
      id: "p-desktop",
      name: "Claude Desktop",
      folderIds: ["all"],
      client: "claude-desktop",
      propose: true,
      lastUsedAt: null,
      createdAt: "2026-12-04T00:00:00.000Z",
    };
    const failedRefresh = vi.fn();
    const failedBox = page.createElement("div", {});
    page.body.append(failedBox);
    const failedRoot = createRoot(failedBox);
    roots.push(failedRoot);
    await act(async () => {
      failedRoot.render(
        createElement(YourAiSection, {
          settings: { ...emptySettings, enabled: true, pairings: [desktopPairing] },
          failed: false,
          clients: [],
          clientsFailed: true,
          switchShown: false,
          setSettings: () => undefined,
          retry: () => undefined,
          refreshClients: failedRefresh,
        }),
      );
    });
    const failedBtn = failedBox.querySelector('[data-testid="agents-programs-refresh"]') as
      | (Element & { click(): void })
      | null;
    expect(failedBtn).not.toBeNull();
    await act(async () => failedBtn?.click());
    expect(failedRefresh).toHaveBeenCalledTimes(1);
  });

  // protects=desktop apps installed without a CLI (such as ChatGPT desktop alongside Claude Code) stay in the Connect list with found apps first, Available to install holds only uninstalled programs, and search finds Connect for every unconnected client in both lists; fails_when=an installed desktop app is hidden in Available to install or search finds no Connect button
  test("Settings › AI list and search across nothing installed, one program, program + desktop app, and desktop app only", async () => {
    const emptySettings: AgentSettings = {
      enabled: false,
      paused: null,
      pairings: [],
      skills: [],
      skillsOutOfDate: [],
      awaitingInstall: [],
      shimsOutOfDate: [],
      hostedEnabled: [],
      tickedOnly: [],
    };
    const mk = (
      id: AgentClient["id"],
      name: string,
      opts: Partial<AgentClient> = {},
    ): AgentClient => ({
      id,
      name,
      otherNames: opts.otherNames ?? [],
      chat: opts.chat ?? false,
      installed: opts.installed ?? false,
      setup: opts.setup ?? "file",
      skillPath: null,
      installUrl: opts.installUrl ?? "https://example.com/install",
      ...opts,
    });
    const base = (
      overrides: Partial<Record<AgentClient["id"], Partial<AgentClient>>>,
    ): AgentClient[] => [
      mk("claude-code", "Claude Code", {
        noteConversation: true,
        noteConversationReady: false,
        ...overrides["claude-code"],
      }),
      mk("codex", "ChatGPT", {
        otherNames: ["Codex", "OpenAI"],
        chat: true,
        noteConversation: true,
        noteConversationReady: false,
        ...overrides.codex,
      }),
      mk("antigravity", "Antigravity", {
        noteConversation: true,
        noteConversationReady: false,
        ...overrides.antigravity,
      }),
      mk("opencode", "OpenCode", {
        setup: "command",
        noteConversation: true,
        noteConversationReady: false,
        ...overrides.opencode,
      }),
      mk("claude-desktop", "Claude", {
        chat: true,
        setup: "bundle",
        ...overrides["claude-desktop"],
      }),
      mk("cursor", "Cursor", { setup: "link", ...overrides.cursor }),
      mk("other", "Other agent", { setup: "manual" }),
    ];
    // Sort found first as listAgentClients does.
    const sorted = (list: AgentClient[]) => [
      ...list.filter((c) => c.installed),
      ...list.filter((c) => !c.installed),
    ];

    const mount = async (clients: AgentClient[]) => {
      useAppStore.setState({
        chatReadiness: { ready: false, reason: "no-provider" },
        connectorsOn: false,
        settings: { language: "en", user: {}, device: {} },
      } as never);
      const container = page.createElement("div", {});
      page.body.append(container);
      const root = createRoot(container);
      roots.push(root);
      await act(async () => {
        root.render(
          createElement(YourAiSection, {
            settings: emptySettings,
            failed: false,
            clients,
            clientsFailed: false,
            switchShown: false,
            setSettings: () => undefined,
            retry: () => undefined,
          }),
        );
      });
      const el = container as unknown as HTMLElement;
      const setQuery = async (query: string) => {
        const unfold = el.querySelector('[data-testid="agents-connect-another"]') as
          | (Element & { click(): void })
          | null;
        if (unfold) await act(async () => unfold.click());
        const input = el.querySelector(
          '[data-testid="agents-list-search"]',
        ) as HTMLInputElement | null;
        expect(input).not.toBeNull();
        const setValue = Object.getOwnPropertyDescriptor(
          view.HTMLInputElement.prototype,
          "value",
        )?.set;
        await act(async () => {
          if (input) {
            if (setValue) setValue.call(input, query);
            else input.value = query;
            const reactPropsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
            const props = reactPropsKey
              ? (
                  input as unknown as Record<
                    string,
                    { onChange?: (e: { target: HTMLInputElement }) => void }
                  >
                )[reactPropsKey]
              : undefined;
            if (props?.onChange) props.onChange({ target: input });
            else input.dispatchEvent(new view.Event("input", { bubbles: true }));
          }
        });
      };
      const idsOf = (selector: string) =>
        [...el.querySelectorAll(selector)].map((node) => node.getAttribute("data-client"));
      const connectFor = (id: string) =>
        el.querySelector(`[data-client="${id}"] [data-testid="agent-connect"]`);
      return { el, setQuery, idsOf, connectFor };
    };

    // 1. Nothing installed: every client in Connect list, no Available to install; search finds Connect.
    {
      const none = await mount(sorted(base({})));
      expect(none.idsOf('[data-testid="agent-program"]')).toEqual([]);
      expect(none.idsOf('[data-testid="agent-program-missing"]')).toEqual([]);
      expect(none.idsOf('[data-testid="agent-client"]')).toContain("codex");
      expect(none.connectFor("codex")).not.toBeNull();
      await none.setQuery("ChatGPT");
      expect(none.connectFor("codex")).not.toBeNull();
      expect(none.connectFor("opencode")).toBeNull();
      await none.setQuery("OpenCode");
      expect(none.connectFor("opencode")).not.toBeNull();
      expect(none.connectFor("codex")).toBeNull();
    }

    // 2. One CLI program only (Claude Code): folded Connect another AI…, Available to install has uninstalled CLIs with Connect; search finds Connect in both lists.
    {
      const oneCli = await mount(
        sorted(base({ "claude-code": { installed: true, noteConversationReady: true } })),
      );
      expect(oneCli.idsOf('[data-testid="agent-program"]')).toEqual(["claude-code"]);
      expect(oneCli.idsOf('[data-testid="agent-program-missing"]')).toEqual([
        "codex",
        "antigravity",
        "opencode",
      ]);
      expect(oneCli.el.querySelector('[data-testid="agents-connect-another"]')).not.toBeNull();
      expect(oneCli.connectFor("codex")).not.toBeNull();
      await oneCli.setQuery("ChatGPT");
      expect(oneCli.connectFor("codex")).not.toBeNull();
      expect(oneCli.connectFor("cursor")).toBeNull();
      await oneCli.setQuery("Cursor");
      expect(oneCli.connectFor("cursor")).not.toBeNull();
      expect(oneCli.connectFor("codex")).toBeNull();
      await oneCli.setQuery("OpenCode");
      expect(oneCli.connectFor("opencode")).not.toBeNull();
      expect(oneCli.connectFor("cursor")).toBeNull();
    }

    // 3. One CLI program (Claude Code) + one desktop app (ChatGPT desktop without Codex CLI, plus Antigravity IDE without CLI):
    //    ChatGPT & Antigravity stay in Connect list (found first!), NOT in Available to install; search finds Connect in both lists.
    {
      const mixed = await mount(
        sorted(
          base({
            "claude-code": { installed: true, noteConversationReady: true },
            codex: { installed: true, noteConversationReady: false },
            antigravity: { installed: true, noteConversationReady: false },
          }),
        ),
      );
      expect(mixed.idsOf('[data-testid="agent-program"]')).toEqual(["claude-code"]);
      expect(mixed.idsOf('[data-testid="agent-program-missing"]')).toEqual(["opencode"]);
      const connectIds = mixed.idsOf('[data-testid="agent-client"]');
      expect(connectIds[0]).toBe("codex");
      expect(connectIds).toContain("antigravity");
      expect(mixed.connectFor("codex")).not.toBeNull();
      expect(mixed.connectFor("antigravity")).not.toBeNull();
      expect(mixed.connectFor("opencode")).not.toBeNull();
      await mixed.setQuery("ChatGPT");
      expect(mixed.connectFor("codex")).not.toBeNull();
      expect(mixed.connectFor("opencode")).toBeNull();
      await mixed.setQuery("OpenCode");
      expect(mixed.connectFor("opencode")).not.toBeNull();
      expect(mixed.connectFor("codex")).toBeNull();
    }

    // 4. Desktop app only (ChatGPT desktop installed, no CLI): Connect list open, ChatGPT first, no Available to install; search finds Connect.
    {
      const desktopOnly = await mount(
        sorted(base({ codex: { installed: true, noteConversationReady: false } })),
      );
      expect(desktopOnly.idsOf('[data-testid="agent-program"]')).toEqual([]);
      expect(desktopOnly.idsOf('[data-testid="agent-program-missing"]')).toEqual([]);
      expect(desktopOnly.idsOf('[data-testid="agent-client"]')[0]).toBe("codex");
      expect(desktopOnly.connectFor("codex")).not.toBeNull();
      await desktopOnly.setQuery("ChatGPT");
      expect(desktopOnly.connectFor("codex")).not.toBeNull();
      expect(desktopOnly.connectFor("opencode")).toBeNull();
      await desktopOnly.setQuery("Cursor");
      expect(desktopOnly.connectFor("cursor")).not.toBeNull();
    }
  });
});
