import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { AgentPairing } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const mockState = vi.hoisted(() => ({
  language: "en" as Language,
  meetingSummaryRoute: null as string | null,
  meetingNotesAgentId: null as string | null,
  chatModel: null as { providerId: string; modelId: string } | null,
  agents: [] as AgentPairing[] | null,
  askableAgents: null as AgentPairing[] | null,
  hostedAgents: null as AgentPairing[] | null,
  disconnectedNames: {} as Record<string, string>,
  updateSettings: vi.fn(async (_patch: unknown) => undefined),
  openSettings: vi.fn(),
}));

vi.mock("../../src/renderer/src/i18n", () => ({
  useT: () => (key: MessageKey, params?: MessageParams) =>
    translate(mockState.language, key, params),
}));

vi.mock("../../src/renderer/src/store", () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      settings: {
        device: {
          meetingSummaryRoute: mockState.meetingSummaryRoute,
          meetingNotesAgentId: mockState.meetingNotesAgentId,
        },
        user: {
          chatModel: mockState.chatModel,
        },
      },
      chatReadiness: null,
      updateSettings: mockState.updateSettings,
      openSettings: mockState.openSettings,
    }),
}));

vi.mock("../../src/renderer/src/askYourAi", () => ({
  useReadAgentsToAsk: () => undefined,
  useAgentsToAskRead: () => mockState.askableAgents ?? mockState.agents,
  useNoteAgentsRead: () => mockState.hostedAgents ?? [],
}));

vi.mock("../../src/renderer/src/agentNote", () => ({
  useAgentPairings: () => mockState.agents,
  useDisconnectedAgentNames: () => mockState.disconnectedNames,
}));

vi.mock("../../src/renderer/src/modelNames", () => ({
  useModelNames: () => (modelId: string) => ({ name: modelId, id: modelId }),
}));

let root: Root | null = null;
let container: HTMLElement;
let MeetingSummarySetting: ComponentType;
let MeetingNotesAgentSetting: ComponentType;

const pairing = (
  id: string,
  name: string,
  client: AgentPairing["client"],
  folderIds: string[] = ["all"],
): AgentPairing => ({
  id,
  name,
  client,
  folderIds,
  propose: true,
  createdAt: "2026-11-01T00:00:00.000Z",
  lastUsedAt: null,
});

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);

beforeAll(async () => {
  const summaryMod = await import(
    "../../src/renderer/src/components/meetings/MeetingSummarySetting"
  );
  const notesMod = await import(
    "../../src/renderer/src/components/meetings/MeetingNotesAgentSetting"
  );
  MeetingSummarySetting = summaryMod.MeetingSummarySetting;
  MeetingNotesAgentSetting = notesMod.MeetingNotesAgentSetting;
});

beforeEach(() => {
  const document = new DOMParser().parseFromString(
    "<html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  Object.assign(globalThis, {
    document,
    window,
    HTMLElement: window.HTMLElement,
    HTMLSelectElement: window.HTMLSelectElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  container = globalThis.document.createElement("div");
  globalThis.document.body.appendChild(container);
  root = createRoot(container);
  mockState.language = "en";
  mockState.meetingSummaryRoute = null;
  mockState.meetingNotesAgentId = null;
  mockState.chatModel = null;
  mockState.agents = [];
  mockState.askableAgents = null;
  mockState.hostedAgents = null;
  mockState.disconnectedNames = {};
  mockState.updateSettings.mockClear();
  mockState.openSettings.mockClear();
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
});

describe("MeetingSummarySetting", () => {
  test("drops pending choice and closes disclosure when the saved grant changes elsewhere", async () => {
    const codex = pairing("codex-id", "Codex", "codex");
    const claude = pairing("claude-id", "Claude Code", "claude-code");
    mockState.agents = [codex, claude];
    mockState.meetingSummaryRoute = codex.id;
    mockState.meetingNotesAgentId = codex.id;

    await act(async () => {
      root?.render(createElement(MeetingSummarySetting));
    });
    const select = byTestId("meeting-summary-route") as HTMLSelectElement;
    expect(select.value).toBe(codex.id);
    expect(byTestId("meeting-summary-consent")).toBeNull();

    await act(async () => {
      for (const option of select.querySelectorAll("option")) {
        (option as HTMLOptionElement).selected = option.getAttribute("value") === claude.id;
      }
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(select.value).toBe(claude.id);
    expect(byTestId("meeting-summary-consent")).not.toBeNull();
    expect(mockState.updateSettings).not.toHaveBeenCalled();

    mockState.meetingSummaryRoute = null;
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;
    await act(async () => {
      root?.render(createElement(MeetingSummarySetting));
    });
    expect(byTestId("meeting-summary-consent")).toBeNull();
    expect((byTestId("meeting-summary-route") as HTMLSelectElement).value).toBe("");

    mockState.meetingSummaryRoute = codex.id;
    mockState.meetingNotesAgentId = codex.id;
    await act(async () => {
      root?.render(createElement(MeetingSummarySetting));
    });
    expect(byTestId("meeting-summary-consent")).toBeNull();
    expect((byTestId("meeting-summary-route") as HTMLSelectElement).value).toBe(codex.id);
  });

  test("keeps pending summary disclosure open when AI for meeting notes changes while summary is Off", async () => {
    const codex = pairing("codex-id", "Codex", "codex");
    const claude = pairing("claude-id", "Claude Code", "claude-code");
    mockState.agents = [codex, claude];
    mockState.meetingSummaryRoute = null;
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;

    await act(async () => {
      root?.render(createElement(MeetingSummarySetting));
    });
    const select = byTestId("meeting-summary-route") as HTMLSelectElement;
    await act(async () => {
      for (const option of select.querySelectorAll("option")) {
        (option as HTMLOptionElement).selected = option.getAttribute("value") === claude.id;
      }
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(byTestId("meeting-summary-consent")).not.toBeNull();
    expect(select.value).toBe(claude.id);

    mockState.meetingNotesAgentId = codex.id;
    await act(async () => {
      root?.render(createElement(MeetingSummarySetting));
    });
    expect(byTestId("meeting-summary-consent")).not.toBeNull();
    expect((byTestId("meeting-summary-route") as HTMLSelectElement).value).toBe(claude.id);
  });
});

describe("MeetingNotesAgentSetting", () => {
  test("shows a disconnected chosen AI as disabled and offers Connect your AI when none remain", async () => {
    mockState.agents = [];
    mockState.meetingNotesAgentId = "codex-id";
    mockState.disconnectedNames = { "codex-id": "Codex" };

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const select = container.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("codex-id");
    const option = select.querySelector('option[value="codex-id"]') as HTMLOptionElement;
    expect(option.textContent).toBe("Codex (not connected)");
    expect(option.hasAttribute("disabled")).toBe(true);

    const connect = byTestId("meeting-notes-agent-connect-ai");
    expect(connect).not.toBeNull();
    await act(async () => {
      connect?.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(mockState.openSettings).toHaveBeenCalledWith("ai");
  });

  test("keeps a disconnected chosen AI disabled without Connect your AI when another AI is connected", async () => {
    mockState.agents = [pairing("claude-id", "Claude Code", "claude-code")];
    mockState.meetingNotesAgentId = "codex-id";
    mockState.disconnectedNames = { "codex-id": "Codex" };

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const option = container.querySelector('option[value="codex-id"]') as HTMLOptionElement;
    expect(option.textContent).toBe("Codex (not connected)");
    expect(option.hasAttribute("disabled")).toBe(true);
    expect(byTestId("meeting-notes-agent-connect-ai")).toBeNull();
  });

  test("profile with connected AI and no app model uses the core's hosted-first candidate, not pairings[0]", async () => {
    const goose = pairing("goose-id", "Goose", "goose", ["all"]);
    const claude = pairing("claude-id", "Claude Code", "claude-code", ["all"]);
    mockState.agents = [goose, claude];
    mockState.askableAgents = [goose, claude];
    mockState.hostedAgents = [claude];
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("claude-id");
    const labels = [...select.querySelectorAll("option")].map((o) => o.textContent);
    expect(labels).toEqual(["Goose", "Claude Code"]);
  });

  test("says 'Depends on the note' when the core's choice varies by Note folder", async () => {
    const goose = pairing("goose-id", "Goose", "goose", ["all"]);
    const claude = pairing("claude-id", "Claude Code", "claude-code", ["folder-1"]);
    mockState.agents = [goose, claude];
    mockState.askableAgents = [goose, claude];
    mockState.hostedAgents = [claude];
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("");
    const labels = [...select.querySelectorAll("option")].map((o) => o.textContent);
    expect(labels).toEqual(["Depends on the note", "Goose", "Claude Code"]);
  });

  test("says 'Depends on the note' for a lone AI scoped to one folder, and names a lone all-folders AI", async () => {
    const scopedClaude = pairing("claude-id", "Claude Code", "claude-code", ["folder-1"]);
    mockState.agents = [scopedClaude];
    mockState.askableAgents = [scopedClaude];
    mockState.hostedAgents = [scopedClaude];
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    let select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "Depends on the note",
      "Claude Code",
    ]);

    const allClaude = pairing("claude-id", "Claude Code", "claude-code", ["all"]);
    mockState.agents = [allClaude];
    mockState.askableAgents = [allClaude];
    mockState.hostedAgents = [allClaude];
    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("claude-id");
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "Claude Code",
    ]);
  });

  test("says 'None ready' when pairings exist but none are askable", async () => {
    const claude = pairing("claude-id", "Claude Code", "claude-code", []);
    mockState.agents = [claude];
    mockState.askableAgents = [];
    mockState.hostedAgents = [];
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = null;

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("");
    const disabled = select.querySelector('option[value=""]') as HTMLOptionElement;
    expect(disabled.textContent).toBe("None ready");
    expect(disabled.hasAttribute("disabled")).toBe(true);
  });

  test("profile with an app model configured and a connected AI shows the app model first with connected AIs listed", async () => {
    mockState.agents = [pairing("goose-id", "Goose", "goose")];
    mockState.askableAgents = null;
    mockState.hostedAgents = null;
    mockState.meetingNotesAgentId = null;
    mockState.chatModel = { providerId: "anthropic", modelId: "claude-sonnet-4-5" };

    await act(async () => {
      root?.render(createElement(MeetingNotesAgentSetting));
    });
    const select = byTestId("meeting-notes-agent") as HTMLSelectElement;
    expect(select.value).toBe("");
    const labels = [...select.querySelectorAll("option")].map((o) => o.textContent);
    expect(labels).toEqual(["claude-sonnet-4-5", "Goose"]);
  });
});
