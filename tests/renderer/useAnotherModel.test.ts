/**
 * "Use another model" / "Choose another model" on problem lines (#4891): from a check whose plan
 * hit a problem, from Edit with AI, and from old Answers, pressing the button opens Settings › AI
 * at the model row and focuses the model picker in Settings.
 */
import { DOMParser } from "linkedom";
import { type ComponentType, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  ChatModelGroup,
  ChatProvider,
  ProviderErrorKind,
  SignInRouteProblem,
} from "../../src/core/api";

const page = new DOMParser().parseFromString("<html><body></body></html>", "text/html");
Object.defineProperty(page, "styleSheets", { value: [] });
const view = page.defaultView;

const CLAUDE_PROVIDER: ChatProvider = {
  id: "claude-1",
  kind: "claude-account",
  catalogId: "anthropic",
  endpoint: null,
  baseUrl: null,
  hasApiKey: false,
  service: { id: "anthropic:claude", name: "Claude" },
};

const COPILOT_PROVIDER: ChatProvider = {
  id: "copilot-1",
  kind: "copilot",
  catalogId: null,
  endpoint: null,
  baseUrl: null,
  hasApiKey: false,
  service: { id: "github:copilot", name: "GitHub Copilot" },
};

const OLLAMA_PROVIDER: ChatProvider = {
  id: "ollama-1",
  kind: "ollama",
  catalogId: null,
  endpoint: null,
  baseUrl: "http://127.0.0.1:11434",
  hasApiKey: false,
  service: null,
};

const GROUPS: readonly ChatModelGroup[] = [
  {
    provider: CLAUDE_PROVIDER,
    models: ["claude-sonnet-5-5"],
    names: { "claude-sonnet-5-5": "Claude Sonnet 5.5" },
    other: [],
    added: [],
    offered: ["claude-sonnet-5-5"],
    hidden: [],
    about: {},
    prices: null,
    unknown: [],
    cloud: [],
  },
  {
    provider: COPILOT_PROVIDER,
    models: ["gpt-5"],
    names: { "gpt-5": "GPT-5" },
    other: [],
    added: [],
    offered: ["gpt-5"],
    hidden: [],
    about: {},
    prices: null,
    unknown: [],
    cloud: [],
  },
  {
    provider: OLLAMA_PROVIDER,
    models: ["llama3"],
    names: { llama3: "Llama 3" },
    other: [],
    added: [],
    offered: ["llama3"],
    hidden: [],
    about: {},
    prices: null,
    unknown: [],
    cloud: [],
  },
];

const methods = new Proxy(
  {
    on: () => () => undefined,
    listAgents: () => Promise.resolve([]),
    listChatProviders: () => Promise.resolve([CLAUDE_PROVIDER, COPILOT_PROVIDER, OLLAMA_PROVIDER]),
    listChatModels: () => Promise.resolve(GROUPS),
    getClaudeAccount: () => Promise.resolve({ available: true, signedIn: true }),
    getCopilot: () =>
      Promise.resolve({ signedIn: true, profiles: [{ id: "github", name: "GitHub" }] }),
  },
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
  Element: view.Element,
  Node: view.Node,
  SVGElement: view.SVGElement,
  requestAnimationFrame: (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  },
  cancelAnimationFrame: () => undefined,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  vi.stubGlobal(name, value);
}
vi.stubGlobal("navigator", { userAgent: "node", languages: ["en"], onLine: true });
let focused: Element | null = null;
Object.defineProperty(view.HTMLElement.prototype, "scrollIntoView", {
  value: () => undefined,
  configurable: true,
});
Object.defineProperty(view.HTMLElement.prototype, "focus", {
  value: function focus(this: Element) {
    focused = this;
  },
  configurable: true,
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useAnswers } = await import("../../src/renderer/src/answers");
const { useSavedProviders } = await import("../../src/renderer/src/savedProviders");
const { useAppStore } = await import("../../src/renderer/src/store");
const { wayBackRun } = await import("../../src/renderer/src/routeSignIn");

const editStatusPath = "../../src/renderer/src/editor/EditStatus.tsx";
const {
  editProblemParts,
}: {
  editProblemParts: typeof import("../../src/renderer/src/editor/EditStatus").editProblemParts;
} = await import(editStatusPath);
const i18nPath = "../../src/renderer/src/i18n.ts";
const {
  useLanguage,
  useT,
}: {
  useLanguage: typeof import("../../src/renderer/src/i18n").useLanguage;
  useT: typeof import("../../src/renderer/src/i18n").useT;
} = await import(i18nPath);
const problemLinePath = "../../src/renderer/src/components/ProblemLine.tsx";
const {
  ProblemLine,
}: {
  ProblemLine: typeof import("../../src/renderer/src/components/ProblemLine").ProblemLine;
} = await import(problemLinePath);

function EditProblem({
  mindId,
  problem,
}: {
  mindId: string;
  problem: { kind: "local-mode" } | { kind: "block-too-long"; cause: "model"; model: string };
}) {
  const t = useT();
  const language = useLanguage();
  const openSettings = useAppStore((state) => state.openSettings);
  const parts = editProblemParts(problem, t, language, openSettings, mindId);
  const Line = ProblemLine as (
    props: Omit<Parameters<typeof ProblemLine>[0], "children">,
  ) => ReturnType<typeof ProblemLine>;
  return createElement(
    Line,
    {
      role: parts.role,
      ...(parts.action && { action: { label: parts.action.label, onClick: parts.action.run } }),
      ...(parts.also && { also: { label: parts.also.label, onClick: parts.also.run } }),
    },
    parts.text,
  );
}

const answerViewPath = "../../src/renderer/src/editor/AnswerView.tsx";
const {
  AnswerError,
  NoCitationsLine,
}: {
  AnswerError: ComponentType<{
    kind: ProviderErrorKind;
    modelId: string | null;
    providerId: string | null;
    resetsAt: string | null;
    signInRoute?: SignInRouteProblem | null;
    details: string | null;
    onOpenSettings: (page: string, at?: string) => void;
  }>;
  NoCitationsLine: ComponentType<{ modelId: string | null; providerId: string | null }>;
} = await import(answerViewPath);

const ollamaProblemsPath = "../../src/renderer/src/components/providers/OllamaProblems.tsx";
const {
  LocalModelRefusedLine,
}: {
  LocalModelRefusedLine: ComponentType<{ model: string; details: string | null }>;
} = await import(ollamaProblemsPath);

const jobsSectionPath = "../../src/renderer/src/components/ai/JobsSection.tsx";
const {
  JobsSection,
}: {
  JobsSection: ComponentType<{
    groups: readonly ChatModelGroup[];
    providers: readonly ChatProvider[];
    services: {
      loading: boolean;
      error: string | null;
      list: readonly [];
      reload: () => void;
    };
    rerank: null;
    onRerank: () => void;
    checkDecision: null;
    noModel: boolean;
  }>;
} = await import(jobsSectionPath);

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

async function mount(element: ReturnType<typeof createElement>) {
  host = page.createElement("div", {}) as unknown as HTMLDivElement;
  page.body.appendChild(host as unknown as Node);
  root = createRoot(host as unknown as Element);
  await act(async () => {
    root?.render(element);
    await Promise.resolve();
  });
}

beforeEach(() => {
  focused = null;
  useAppStore.setState({
    settingsOpen: false,
    settingsPage: "general",
    settingsAt: null,
  });
  useAnswers.setState({ models: [...GROUPS] });
  useSavedProviders.setState({
    ids: new Set([CLAUDE_PROVIDER.id, COPILOT_PROVIDER.id, OLLAMA_PROVIDER.id]),
    providers: [CLAUDE_PROVIDER, COPILOT_PROVIDER, OLLAMA_PROVIDER],
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

function focusableSettings(): ReturnType<typeof createElement> {
  return createElement(JobsSection, {
    groups: GROUPS,
    providers: [CLAUDE_PROVIDER, COPILOT_PROVIDER, OLLAMA_PROVIDER],
    services: { loading: false, error: null, list: [], reload: () => undefined },
    rerank: null,
    onRerank: () => undefined,
    checkDecision: null,
    noModel: false,
  });
}

function modelPicker(): Element | null {
  return host?.querySelector('[data-testid="model-default-chatModel"]') ?? null;
}

describe("Use another model opens Settings › AI and focuses the model picker (#4891)", () => {
  // protects="Use another model" on a plan problem opens Settings › AI at chat-model and focuses the model picker; fails_when=the button does nothing or Settings does not focus the model picker.
  test("pressing Use another model on a check's plan problem opens Settings › AI and focuses the model picker", async () => {
    const openSettings = useAppStore.getState().openSettings;
    await mount(
      createElement(
        "div",
        null,
        createElement(AnswerError, {
          kind: "rate-limit",
          modelId: "claude-sonnet-5-5",
          providerId: CLAUDE_PROVIDER.id,
          resetsAt: null,
          signInRoute: "plan-limit",
          details: null,
          onOpenSettings: openSettings as (page: string, at?: string) => void,
        }),
        focusableSettings(),
      ),
    );
    const buttons = [...(host?.querySelectorAll("button") ?? [])];
    const useAnother = buttons.find((b) => b.textContent?.includes("Use another model"));
    expect(useAnother).toBeDefined();
    await act(async () => {
      useAnother?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    const picker = modelPicker();
    expect(picker).not.toBeNull();
    expect(focused).toBe(picker);
  });

  test("pressing Use another model on a Copilot plan problem opens Settings › AI and focuses the model picker", async () => {
    const openSettings = useAppStore.getState().openSettings;
    await mount(
      createElement(
        "div",
        null,
        createElement(AnswerError, {
          kind: "refused",
          modelId: "gpt-5",
          providerId: COPILOT_PROVIDER.id,
          resetsAt: null,
          signInRoute: "no-plan",
          details: null,
          onOpenSettings: openSettings as (page: string, at?: string) => void,
        }),
        focusableSettings(),
      ),
    );
    const buttons = [...(host?.querySelectorAll("button") ?? [])];
    const useAnother = buttons.find((b) => b.textContent?.includes("Use another model"));
    expect(useAnother).toBeDefined();
    await act(async () => {
      useAnother?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    expect(focused).toBe(modelPicker());
  });

  test("pressing Choose another model from Edit with AI opens Settings › AI and focuses the model picker", async () => {
    await mount(
      createElement(
        "div",
        null,
        createElement(EditProblem, {
          mindId: "mind-1",
          problem: { kind: "local-mode" },
        }),
        focusableSettings(),
      ),
    );
    const buttons = [...(host?.querySelectorAll("button") ?? [])];
    const chooseAnother = buttons.find((b) => b.textContent?.includes("Choose another model"));
    expect(chooseAnother).toBeDefined();
    await act(async () => {
      chooseAnother?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    expect(focused).toBe(modelPicker());
  });

  test("pressing Choose another model from Edit with AI's model-window problem focuses the model picker", async () => {
    await mount(
      createElement(
        "div",
        null,
        createElement(EditProblem, {
          mindId: "mind-1",
          problem: { kind: "block-too-long", cause: "model", model: "Claude Sonnet 5.5" },
        }),
        focusableSettings(),
      ),
    );
    const buttons = [...(host?.querySelectorAll("button") ?? [])];
    const chooseAnother = buttons.find((b) => b.textContent?.includes("Choose another model"));
    expect(chooseAnother).toBeDefined();
    await act(async () => {
      chooseAnother?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    expect(focused).toBe(modelPicker());
  });

  test("LocalModelRefusedLine and NoCitationsLine open Settings › AI at chat-model and focus the picker", async () => {
    await mount(
      createElement(
        "div",
        null,
        createElement(LocalModelRefusedLine, { model: "Claude Sonnet 5.5", details: null }),
        focusableSettings(),
      ),
    );
    const localBtn = [...(host?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("Choose another model"),
    );
    expect(localBtn).toBeDefined();
    await act(async () => {
      localBtn?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    expect(focused).toBe(modelPicker());

    act(() => root?.unmount());
    host?.remove();
    focused = null;
    useAppStore.setState({ settingsOpen: false, settingsPage: "general", settingsAt: null });

    await mount(
      createElement(
        "div",
        null,
        createElement(NoCitationsLine, {
          modelId: "claude-sonnet-5-5",
          providerId: CLAUDE_PROVIDER.id,
        }),
        focusableSettings(),
      ),
    );
    const noCitesBtn = host?.querySelector(
      '[data-testid="answer-choose-model"]',
    ) as HTMLButtonElement | null;
    expect(noCitesBtn).not.toBeNull();
    await act(async () => {
      noCitesBtn?.click();
      await Promise.resolve();
    });
    expect(useAppStore.getState()).toMatchObject({
      settingsOpen: true,
      settingsPage: "ai",
      settingsAt: null,
    });
    expect(focused).toBe(modelPicker());
  });

  test("wayBackRun routes use-another-model to Settings › AI chat-model for every sign-in route", () => {
    for (const route of ["claude-account", "copilot"] as const) {
      const opened: unknown[][] = [];
      const run = wayBackRun(route, "use-another-model", {
        onOpenSettings: (...args) => opened.push(args),
      });
      expect(run).toBeDefined();
      run?.();
      expect(opened).toEqual([["ai", "chat-model"]]);
    }
  });
});
