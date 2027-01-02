import { DOMParser } from "linkedom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Meeting, ProviderError } from "../../src/core/api";
import type { Language } from "../../src/core/language";
import type { RouteProblemWords } from "../../src/core/providers/signInRoutes";
import { translate } from "../../src/shared/i18n";

const state = { language: "en" as Language };

vi.mock("../../src/renderer/src/i18n", () => ({
  useLanguage: () => state.language,
  languageNow: () => state.language,
  useT: () => (key: string, params?: Record<string, string | number>) =>
    translate(state.language, key as Parameters<typeof translate>[1], params),
  translateNow: (key: string, params?: Record<string, string | number>) =>
    translate(state.language, key as Parameters<typeof translate>[1], params),
}));

vi.mock("../../src/renderer/src/core", () => ({
  core: new Proxy(
    {
      on: () => () => {},
      listSourceProviders: vi.fn(async () => []),
      listChatProviders: vi.fn(async () => []),
      listChatModels: vi.fn(async () => []),
      listMeetings: vi.fn(async () => []),
      getAgents: vi.fn(async () => []),
      getClaudeAccount: vi.fn(async () => ({ available: false })),
      getCopilot: vi.fn(async () => ({ profiles: [] })),
      setChatModelInMenu: vi.fn(async () => undefined),
    } as Record<string, unknown>,
    {
      get: (target, prop: string) => (prop in target ? target[prop] : vi.fn(async () => undefined)),
    },
  ),
}));

import { DocumentSearchDetail } from "../../src/renderer/src/components/ai/DocumentSearchDetail";
import { FindSourcesPanel } from "../../src/renderer/src/components/FindSourcesPanel";
import { MeetingFillLine } from "../../src/renderer/src/components/MeetingFillLine";
import { ProblemLine } from "../../src/renderer/src/components/ProblemLine";
import { TestResult } from "../../src/renderer/src/components/providers/ProviderForm";
import { RouteProblemLine } from "../../src/renderer/src/components/providers/RouteProblemLine";
import { AnswerError } from "../../src/renderer/src/editor/AnswerView";
import { editProblemParts } from "../../src/renderer/src/editor/EditStatus";
import { serviceSaidText } from "../../src/renderer/src/errors";
import { useFindSources } from "../../src/renderer/src/findSources";

const dom = new DOMParser().parseFromString(
  "<!doctype html><html><head></head><body></body></html>",
  "text/html",
);
Object.assign(globalThis, {
  window: globalThis,
  addEventListener: () => {},
  removeEventListener: () => {},
  HTMLIFrameElement: class {},
  document: dom,
  HTMLElement: dom.defaultView.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
if (typeof navigator === "undefined") {
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
}

const RAW_UNKNOWN = "organisation has no access to model gpt-5-private\nsecond line ignored";
const EXPECTED_WORDS = "organisation has no access to model gpt-5-private";
const RAW_KNOWN = "Rate limit exceeded for org_123";

const expectedServiceSaid = (language: Language, words = EXPECTED_WORDS) =>
  translate(language, "error.serviceSaid", { words });

let container: HTMLElement;
let root: Root;

const render = async (element: React.ReactElement) => {
  await act(async () => {
    root.render(element);
  });
};

beforeEach(() => {
  state.language = "en";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  useFindSources.setState({ open: false, result: null, error: null, providers: [], adds: {} });
});

describe("serviceSaidText redaction and truncation", () => {
  test("keeps first line, strips secrets, and truncates to 300 characters", () => {
    const t = (key: string, params?: Record<string, string | number>) =>
      translate("en", key as Parameters<typeof translate>[1], params);
    const withSecret = serviceSaidText(
      "refused with Bearer sampletoken1234 and api_key=example_value\nstack trace",
      t,
    );
    expect(withSecret).toBe(
      "The service said: refused with Bearer [redacted] and api_key=[redacted]",
    );
    const long = serviceSaidText("x".repeat(400), t);
    expect(long).toBe(`The service said: ${"x".repeat(299)}…`);
    expect(serviceSaidText("   \n  ", t)).toBeUndefined();
  });
});

describe.each(["en", "zh-CN"] as const)("unknown vs known service refusals (%s)", (language) => {
  beforeEach(() => {
    state.language = language;
  });

  test("1. Answers (AnswerError and RouteProblemLine)", async () => {
    await render(
      createElement(AnswerError, {
        kind: "unknown",
        modelId: "gpt-5",
        providerId: null,
        resetsAt: null,
        details: RAW_UNKNOWN,
        onOpenSettings: () => {},
      }),
    );
    const unknownLine = container.querySelector('[data-testid="answer-error"] [role="alert"]');
    expect(unknownLine?.textContent).toContain(
      translate(language, "answer.error.unknown", {
        model: "gpt-5",
        service: translate(language, "answer.error.thisService"),
      }),
    );
    expect(unknownLine?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(unknownLine?.getAttribute("data-service-said")).toBe("true");

    await render(
      createElement(AnswerError, {
        kind: "rate-limit",
        modelId: "gpt-5",
        providerId: null,
        resetsAt: null,
        details: RAW_KNOWN,
        onOpenSettings: () => {},
      }),
    );
    const knownLine = container.querySelector('[data-testid="answer-error"] [role="alert"]');
    expect(knownLine?.getAttribute("title")).toBeNull();
    expect(knownLine?.getAttribute("data-service-said")).toBeNull();

    const unknownWords: RouteProblemWords = {
      line: "providers.test.unknown",
      waysBack: ["try-again"],
    };
    await render(
      createElement(RouteProblemLine, {
        route: "copilot",
        words: unknownWords,
        kind: "unknown",
        resetsAt: null,
        details: RAW_UNKNOWN,
        onOpenSettings: () => {},
      }),
    );
    const routeUnknown = container.querySelector('[data-testid="answer-error"] [role="alert"]');
    expect(routeUnknown?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(routeUnknown?.getAttribute("data-service-said")).toBe("true");

    const knownWords: RouteProblemWords = {
      line: "chatgpt.test.plan-limit",
      waysBack: ["try-again"],
    };
    await render(
      createElement(RouteProblemLine, {
        route: "copilot",
        words: knownWords,
        kind: "rate-limit",
        resetsAt: null,
        details: RAW_KNOWN,
        onOpenSettings: () => {},
      }),
    );
    const routeKnown = container.querySelector('[data-testid="answer-error"] [role="alert"]');
    expect(routeKnown?.getAttribute("title")).toBeNull();
    expect(routeKnown?.getAttribute("data-service-said")).toBeNull();
  });

  test("2. Edits (editProblemParts)", async () => {
    const t = ((key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params)) as Parameters<typeof editProblemParts>[1];
    const openSettings = () => undefined;
    const Line = ProblemLine as (
      props: Omit<Parameters<typeof ProblemLine>[0], "children">,
    ) => ReturnType<typeof ProblemLine>;
    const unknownErr: ProviderError = { kind: "unknown", message: RAW_UNKNOWN };
    const unknownParts = editProblemParts(
      { kind: "failed", error: unknownErr, retry: () => {} },
      t,
      language,
      openSettings,
      "mind-1",
    );
    await render(
      createElement(
        Line,
        {
          role: unknownParts.role,
          testId: "edit-problem",
          serviceSaid: unknownParts.serviceSaid,
        },
        unknownParts.text,
      ),
    );
    const unknownLine = container.querySelector('[data-testid="edit-problem"]');
    expect(unknownLine?.textContent).toContain(translate(language, "error.action.plain"));
    expect(unknownLine?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(unknownLine?.getAttribute("data-service-said")).toBe("true");

    const knownErr: ProviderError = { kind: "rate-limit", message: RAW_KNOWN };
    const knownParts = editProblemParts(
      { kind: "failed", error: knownErr, retry: () => {} },
      t,
      language,
      openSettings,
      "mind-1",
    );
    await render(
      createElement(
        Line,
        {
          role: knownParts.role,
          testId: "edit-problem",
          serviceSaid: knownParts.serviceSaid,
        },
        knownParts.text,
      ),
    );
    const knownLine = container.querySelector('[data-testid="edit-problem"]');
    expect(knownLine?.textContent).toContain(translate(language, "providers.test.rate-limit"));
    expect(knownLine?.getAttribute("title")).toBeNull();
    expect(knownLine?.getAttribute("data-service-said")).toBeNull();
  });

  test("3. Meeting summaries (MeetingFillLine)", async () => {
    const baseMeeting = {
      id: "m-1",
      mindId: "mind-1",
      kind: "meeting",
      status: "stopped",
      startedAt: "2026-01-01T00:00:00Z",
      stoppedAt: "2026-01-01T00:10:00Z",
      transcript: null,
      notes: null,
      fill: {
        state: "failed",
        mode: "sections",
        local: false,
        omitted: 0,
        unfinishedParts: 0,
        problem: { kind: "model", error: "unknown", message: RAW_UNKNOWN },
      },
    } as unknown as Meeting;

    await render(createElement(MeetingFillLine, { meeting: baseMeeting }));
    const unknownLine = container.querySelector('[data-testid="meeting-fill-line"]');
    expect(unknownLine?.textContent).toContain(translate(language, "meetings.fill.problem.model"));
    expect(unknownLine?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(unknownLine?.getAttribute("data-service-said")).toBe("true");

    const knownMeeting = {
      ...baseMeeting,
      fill: {
        ...baseMeeting.fill,
        problem: { kind: "model", error: "rate-limit", message: RAW_KNOWN },
      },
    } as unknown as Meeting;
    await render(createElement(MeetingFillLine, { meeting: knownMeeting }));
    const knownLine = container.querySelector('[data-testid="meeting-fill-line"]');
    expect(knownLine?.getAttribute("title")).toBeNull();
    expect(knownLine?.getAttribute("data-service-said")).toBeNull();
  });

  test("4. Find sources (FindSourcesPanel)", async () => {
    useFindSources.setState({
      open: true,
      query: "harbour",
      result: {
        outcome: "found",
        works: [],
        providers: [
          {
            id: "openalex",
            name: "OpenAlex",
            count: 0,
            failure: { reason: "service-error", message: RAW_UNKNOWN },
          },
          {
            id: "crossref",
            name: "Crossref",
            count: 0,
            failure: { reason: "rate-limited", message: RAW_KNOWN },
          },
        ],
      },
    });
    await render(createElement(FindSourcesPanel));
    const problems = [...container.querySelectorAll('[data-testid="find-sources-problem"]')];
    expect(problems).toHaveLength(2);
    expect(problems[0]?.textContent).toContain(
      translate(language, "sources.problem.service-error", { provider: "OpenAlex" }),
    );
    expect(problems[0]?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(problems[0]?.getAttribute("data-service-said")).toBe("true");

    expect(problems[1]?.textContent).toContain(
      translate(language, "sources.problem.rate-limited", { provider: "Crossref" }),
    );
    expect(problems[1]?.getAttribute("title")).toBeNull();
    expect(problems[1]?.getAttribute("data-service-said")).toBeNull();
  });

  test("5. Document search (DocumentSearchDetail)", async () => {
    const provider = {
      kind: "openai" as const,
      modelId: "text-embedding-3-small",
      dimensions: 1536,
      service: { id: "openai" as const, name: "OpenAI" },
      hasApiKey: true,
      baseUrl: null,
    };
    await render(
      createElement(DocumentSearchDetail, {
        off: false,
        provider,
        rebuild: null,
        error: { kind: "unknown", message: RAW_UNKNOWN },
        onRevert: () => {},
      }),
    );
    const unknownAlert = container.querySelector('[role="alert"]');
    expect(unknownAlert?.textContent).toContain(translate(language, "providers.test.unknown"));
    expect(unknownAlert?.getAttribute("title")).toBe(expectedServiceSaid(language));
    expect(unknownAlert?.getAttribute("data-service-said")).toBe("true");

    await render(
      createElement(DocumentSearchDetail, {
        off: false,
        provider,
        rebuild: null,
        error: { kind: "auth", message: RAW_KNOWN },
        onRevert: () => {},
      }),
    );
    const knownAlert = container.querySelector('[role="alert"]');
    expect(knownAlert?.textContent).toContain(translate(language, "providers.test.auth"));
    expect(knownAlert?.getAttribute("title")).toBeNull();
    expect(knownAlert?.getAttribute("data-service-said")).toBeNull();
  });

  test("6. Re-ranker / connection test (TestResult)", async () => {
    await render(
      createElement(TestResult, {
        result: { ok: false, error: { kind: "unknown", message: RAW_UNKNOWN } },
      }),
    );
    const unknownBox = container.querySelector('[data-testid="connection-test"]');
    expect(unknownBox?.textContent).toContain(translate(language, "providers.test.unknown"));
    const said = unknownBox?.querySelector('[data-service-said="true"]');
    expect(said?.textContent).toBe(expectedServiceSaid(language));

    await render(
      createElement(TestResult, {
        result: { ok: false, error: { kind: "auth", message: RAW_KNOWN } },
      }),
    );
    const knownBox = container.querySelector('[data-testid="connection-test"]');
    expect(knownBox?.textContent).toContain(translate(language, "providers.test.auth"));
    expect(knownBox?.querySelector('[data-service-said="true"]')).toBeNull();
    expect(knownBox?.textContent).not.toContain(RAW_KNOWN);
  });
});
