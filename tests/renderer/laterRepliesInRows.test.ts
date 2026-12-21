import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  AgentPairing,
  Document,
  LibraryGroup,
  LibrarySnapshot,
  OllamaStatus,
  Skill,
  SkillDraft,
} from "../../src/core/api";

/*
 * A reply that comes after a newer one, in a row of Settings, doesn't put the older state back
 * (#2302): the Ollama card's look, an agent's Folders after a refused change, and the Skill
 * editor a draft read opens.
 */

let root: Root | null = null;
let container: HTMLElement;
const calls = new Map<string, (...args: unknown[]) => Promise<unknown>>();

beforeEach(async () => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name: string) =>
        name === "on" ? each.on : (calls.get(name) ?? (() => Promise.resolve(undefined))),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    navigator: { languages: ["en-US"], clipboard: { writeText: async () => undefined } },
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = document.createElement("div", {});
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  container.remove();
  calls.clear();
  vi.unstubAllGlobals();
});

const running: OllamaStatus = {
  running: true,
  baseUrl: "http://127.0.0.1:11434",
  models: ["qwen3.5:4b"],
  cloudModels: [],
  recommendedModel: "qwen3.5:4b",
};

/** A look that ran out of time: nothing was heard. */
const unheard: OllamaStatus = {
  running: false,
  unknown: true,
  baseUrl: "http://127.0.0.1:11434",
  installed: true,
  recommendedModel: "qwen3.5:4b",
};

describe("The Ollama card", () => {
  test("an earlier look that ran out of time doesn't replace a later one that found it running", async () => {
    const looks: PromiseWithResolvers<OllamaStatus>[] = [];
    calls.set("detectOllama", () => {
      const look = Promise.withResolvers<OllamaStatus>();
      looks.push(look);
      return look.promise;
    });
    // Loaded by path, as the other component tests are: the node typecheck reads no JSX.
    const cardPath = "../../src/renderer/src/components/providers/OllamaCard.tsx";
    const { useOllamaStatus } = (await import(cardPath)) as {
      useOllamaStatus(): { status: OllamaStatus | null; detect(): Promise<void> };
    };
    const seen: { now: ReturnType<typeof useOllamaStatus> | null } = { now: null };
    const Probe = () => {
      seen.now = useOllamaStatus();
      return null;
    };
    await act(() => root?.render(createElement(Probe)));
    expect(looks).toHaveLength(1);

    // Look again: Ollama answers this time.
    await act(async () => {
      void seen.now?.detect();
    });
    await act(async () => looks[1]?.resolve(running));
    await act(async () => looks[0]?.resolve(unheard));

    expect(seen.now?.status).toEqual(running);
  });
});

const folder = (id: string, name: string): LibraryGroup => ({
  id,
  name,
  description: "",
  parentId: null,
  countsOwnFiles: false,
  boundFolderId: null,
  keepInside: false,
  createdAt: "2026-10-31T09:00:00.000Z",
  updatedAt: "2026-10-31T09:00:00.000Z",
});

const pairing = (folderIds: string[]): AgentPairing => ({
  id: "pairing",
  name: "Claude Code",
  folderIds,
  client: null,
  propose: false,
  lastUsedAt: null,
  createdAt: "2026-10-31T09:00:00.000Z",
});

describe("A connected agent's Folders", () => {
  test("a refused Note write shows its own reason in Activity", async () => {
    calls.set("listAgentActivity", async () => [
      {
        id: "a",
        pairingId: "pairing",
        tool: "create_mind",
        summary: "",
        outcome: "refused",
        problem: "no-folders",
        writeProblem: "no-folders",
        count: null,
        request: null,
        documentIds: [],
        effects: [],
        durationMs: 0,
        at: "2026-10-31T09:00:00.000Z",
      },
    ]);
    const rowPath = "../../src/renderer/src/components/agents/AgentPairingRow.tsx";
    const { AgentPairingRow } = (await import(rowPath)) as {
      AgentPairingRow: ComponentType<Record<string, unknown>>;
    };
    await act(() =>
      root?.render(
        createElement(AgentPairingRow, {
          pairing: pairing([]),
          skillInstalled: false,
          folders: [],
          justSetUp: null,
          onUndone: () => undefined,
        }),
      ),
    );
    await act(async () => {
      container
        .querySelector('[data-testid="agent-activity-toggle"]')
        ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="agent-activity-call"]')?.textContent).toContain(
      "Share a Folder with it in Settings › AI",
    );
    expect(
      container.querySelector('[data-testid="agent-activity-call"]')?.textContent,
    ).not.toContain("Refused");
  });
  test("a refused change goes back to the Folders the core said last, not those it was asked with", async () => {
    const folders = [
      folder("tides", "Tides"),
      folder("harbours", "Harbours"),
      folder("ports", "Ports"),
    ];
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      documents: folders.map((each) => ({ id: `in ${each.id}`, name: each.name }) as Document),
      library: {
        groups: folders,
        assignments: folders.map((each) => ({ documentId: `in ${each.id}`, groupId: each.id })),
      } as unknown as LibrarySnapshot,
    });
    const updating = Promise.withResolvers<AgentPairing>();
    calls.set("updateAgent", () => updating.promise);
    const rowPath = "../../src/renderer/src/components/agents/AgentPairingRow.tsx";
    const { AgentPairingRow } = (await import(rowPath)) as {
      AgentPairingRow: ComponentType<Record<string, unknown>>;
    };
    const show = (folderIds: string[]) =>
      act(() =>
        root?.render(
          createElement(AgentPairingRow, {
            pairing: pairing(folderIds),
            skillInstalled: false,
            folders,
            justSetUp: null,
            onUndone: () => undefined,
          }),
        ),
      );
    const reads = () => container.querySelector('[data-testid="agent-pairing-reads"]')?.textContent;
    await show(["tides"]);
    await act(async () => {
      container
        .querySelector('[data-testid="agent-folders"]')
        ?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    const harbours = container.querySelector<HTMLInputElement>('[data-folder="harbours"]');
    if (!harbours) throw new Error("The Folders aren't listed.");
    await act(async () => {
      // A click ticks the box first, as a browser's does, then says so.
      harbours.checked = true;
      harbours.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(reads()).toContain("Harbours");

    // Another window gives the agent Ports while this change waits; then the core refuses it.
    await show(["tides", "ports"]);
    await act(async () => updating.reject(new Error("The agent's Folders couldn't be changed.")));

    expect(reads()).toContain("Tides, Ports");
    expect(reads()).not.toContain("Harbours");
  });
});

const skill = (name: string): Skill => ({
  id: name,
  name,
  description: `When ${name} helps.`,
  license: null,
  compatibility: null,
  enabled: true,
  builtIn: false,
  meetingTemplate: true,
  files: [{ path: "SKILL.md", size: 120, script: false }],
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-01T09:00:00.000Z",
});

const draftOf = (name: string): SkillDraft => ({
  name,
  description: `When ${name} helps.`,
  steps: "Read the table.",
});

describe("Settings › Meetings › Meeting templates", () => {
  /** Shows Meeting templates with the User's own templates, each draft read when it is edited as given. */
  async function showTemplates(drafts: Record<string, Promise<SkillDraft>>) {
    // The editor puts the cursor in it and scrolls it into view, which this document can't do.
    Object.assign(window.HTMLElement.prototype, {
      scrollIntoView: () => undefined,
      select: () => undefined,
    });
    // The menu's opening can't be animated here, which motion reports through `reportError`.
    Object.assign(window, { reportError: () => undefined });
    calls.set("getSkillDraft", async (id) => drafts[String(id)]);
    calls.set("listRemovedBuiltInSkills", async () => []);
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({ skills: Object.keys(drafts).map(skill) });
    const settingsPath = "../../src/renderer/src/components/MeetingTemplatesSettings.tsx";
    const { MeetingTemplatesSettings } = (await import(settingsPath)) as {
      MeetingTemplatesSettings: ComponentType;
    };
    await act(async () => root?.render(createElement(MeetingTemplatesSettings)));
  }
  const press = async (selector: string) => {
    const button = container.querySelector(selector);
    if (!button) throw new Error(`Nothing to press: ${selector}.`);
    await act(async () => button.dispatchEvent(new window.Event("click", { bubbles: true })));
  };
  /** Edit in a template's ⋯ menu. */
  const edit = async (name: string) => {
    const row = `[data-skill-name="${name}"]`;
    // The browser shows the popover; this document can't, so the menu hears that it opens.
    const menu = container.querySelector<HTMLElement>(`${row} [data-testid="skill-actions"]`);
    if (!menu) throw new Error(`${name} has no menu.`);
    Object.assign(menu, { hidePopover: () => undefined, matches: () => false });
    const opens = Object.assign(new window.Event("beforetoggle"), { newState: "open" });
    await act(async () => menu.dispatchEvent(opens));
    await press(`${row} [data-testid="skill-edit"]`);
  };
  /** Each template editor shown, by its title. */
  const editors = () =>
    [
      ...container.querySelectorAll(
        '[data-testid="skill-editor"], [data-testid="meeting-template-editor"]',
      ),
    ].map((each) => each.querySelector("span")?.textContent);

  test("a template's draft read before New meeting template was pressed doesn't replace the new one's editor", async () => {
    const reading = Promise.withResolvers<SkillDraft>();
    await showTemplates({ "tide-tables": reading.promise });
    await edit("tide-tables");
    await press('[data-testid="meeting-template-new"]');
    expect(editors()).toEqual(["New meeting template…"]);

    await act(async () => reading.resolve(draftOf("tide-tables")));

    expect(editors()).toEqual(["New meeting template…"]);
  });

  test.each(["before", "after"] as const)(
    "a save that lands %s the next template's draft is read leaves that template's editor open",
    async (when) => {
      const reading = Promise.withResolvers<SkillDraft>();
      await showTemplates({
        "tide-tables": Promise.resolve(draftOf("tide-tables")),
        "harbour-charts": reading.promise,
      });
      const saving = Promise.withResolvers<unknown>();
      calls.set("updateSkill", () => saving.promise);
      await edit("tide-tables");
      await press('[data-testid="skill-editor-save"]');
      await edit("harbour-charts");

      const saved = { ok: true, skill: skill("tide-tables") };
      if (when === "before") await act(async () => saving.resolve(saved));
      await act(async () => reading.resolve(draftOf("harbour-charts")));
      if (when === "after") await act(async () => saving.resolve(saved));

      expect(editors()).toEqual(["Edit harbour-charts"]);
    },
  );

  test("Edit opens the template's editor with its draft when nothing was opened meanwhile", async () => {
    await showTemplates({ "tide-tables": Promise.resolve(draftOf("tide-tables")) });
    await edit("tide-tables");

    expect(editors()).toEqual(["Edit tide-tables"]);
  });
});
