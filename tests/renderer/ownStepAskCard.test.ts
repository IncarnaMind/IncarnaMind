/**
 * Tests for plain-words ask cards on IncarnaMind's own Tools and lookalike protection (#4850).
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NoteQuestion } from "../../src/core/api";
import { actionOfAcpTool } from "../../src/main/acpAsks";
import { actionOfOpenCodeTool } from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";

const SERVER = "incarnamind_note";
const places: Places = { folders: ["/tmp/conv"], home: "/Users/test" };
const steering = agentSteering(places);

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

beforeAll(async () => {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><head></head><body></body></html>",
    "text/html",
  );
  const window = document.defaultView;
  const bridge = new Proxy(
    {
      on: () => () => undefined,
      answerInNote: () => Promise.resolve(),
    },
    {
      get: (target, name) =>
        name in target
          ? (target as Record<string, unknown>)[name as string]
          : () => Promise.resolve(undefined),
    },
  );
  Object.assign(window, { incarnamind: bridge, incarnamindFiles: bridge });
  window.Element.prototype.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }) as DOMRect;
  const globals: Record<string, unknown> = {
    document,
    window,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    Event: window.Event,
    Node: window.Node,
    MutationObserver: window.MutationObserver,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: () => ({}),
    CSS: { escape: (value: string) => value },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language: "en" } } as never);
});

async function renderCard(question: NoteQuestion, agent: string, language: "en" | "zh-CN" = "en") {
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({ settings: { language } } as never);
  const { QuestionCard } = await import("../../src/renderer/src/components/noteAsk/OwnAsk");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      createElement(
        QuestionCard as ComponentType<{
          question: NoteQuestion;
          agent: string;
          mindId: string;
          conversationId: string;
        }>,
        { question, agent, mindId: "m-1", conversationId: "c-1" },
      ),
    );
  });
  return container;
}

const makeQuestion = (action: NoteQuestion["action"]): NoteQuestion => ({
  id: `q-${action.value}-${Math.random()}`,
  action,
  answers: ["option:allow_once", "option:reject_once"],
  options: [
    { id: "allow_once", label: "Allow", kind: "allow_once" },
    { id: "reject_once", label: "Deny", kind: "reject_once" },
  ],
  suggested: [],
  forRequest: [],
});

describe("adapter trust boundary for our own Tools vs lookalikes (#4850)", () => {
  it("marks ourTool only for known IncarnaMind Tools on our own server, never on another server or for an unknown name on our server", () => {
    // 1. Real wrapped Antigravity call to our server with a known Tool -> ourTool set.
    const realWrapped = actionOfAcpTool(
      {
        toolCallId: "agy-1",
        name: "call_mcp_tool",
        kind: "execute",
        rawInput: {
          ServerName: SERVER,
          ToolName: "read_mind",
          Arguments: { mindId: "m-1", named: true },
        },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(realWrapped?.ourTool).toEqual({ tool: "read_mind" });

    // 2. Lookalike A: our Tool's name on ANOTHER server -> ourTool MUST be undefined.
    const otherServerWrapped = actionOfAcpTool(
      {
        toolCallId: "agy-2",
        name: "call_mcp_tool",
        kind: "execute",
        rawInput: {
          ServerName: "other_server",
          ToolName: "read_mind",
          Arguments: { mindId: "m-1" },
        },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(otherServerWrapped).toMatchObject({
      kind: "tool",
      value: "read_mind",
      server: "other_server",
    });
    expect(otherServerWrapped?.ourTool).toBeUndefined();

    const otherServerDirect = actionOfAcpTool(
      {
        toolCallId: "acp-2",
        name: "mcp__other_server__read_mind",
        kind: "other",
        rawInput: { mindId: "m-1" },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(otherServerDirect?.ourTool).toBeUndefined();

    const otherServerOpenCode = actionOfOpenCodeTool(
      {
        toolCallId: "oc-2",
        name: "other_server_read_mind",
        kind: "other",
        rawInput: { mindId: "m-1" },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(otherServerOpenCode?.ourTool).toBeUndefined();

    // 3. Lookalike B: an UNKNOWN tool name on OUR server -> ourTool MUST be undefined.
    const unknownOnOursWrapped = actionOfAcpTool(
      {
        toolCallId: "agy-3",
        name: "call_mcp_tool",
        kind: "execute",
        rawInput: {
          ServerName: SERVER,
          ToolName: "delete_everything",
          Arguments: { all: true },
        },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(unknownOnOursWrapped).toMatchObject({
      kind: "tool",
      value: "delete_everything",
      server: SERVER,
    });
    expect(unknownOnOursWrapped?.ourTool).toBeUndefined();

    const unknownOnOursDirect = actionOfAcpTool(
      {
        toolCallId: "acp-3",
        name: `mcp__${SERVER}__delete_everything`,
        kind: "other",
        rawInput: { all: true },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(unknownOnOursDirect?.ourTool).toBeUndefined();

    const unknownOnOursOpenCode = actionOfOpenCodeTool(
      {
        toolCallId: "oc-3",
        name: `${SERVER}_delete_everything`,
        kind: "other",
        rawInput: { all: true },
      },
      places,
      steering,
      SERVER,
      { forCard: true },
    );
    expect(unknownOnOursOpenCode?.ourTool).toBeUndefined();
  });
});

describe("QuestionCard plain words for IncarnaMind's own Tools (#4850)", () => {
  it("renders plain words for read_mind (this note & other note), propose_changes, create_mind, check_mind_yourself in EN and zh-CN and keeps Tool name + full input in Show details", async () => {
    const readThis = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "read_mind",
        server: SERVER,
        input: [
          { name: "mindId", value: "m-1" },
          { name: "named", value: "true" },
        ],
        ourTool: { tool: "read_mind", thisNote: true },
      }),
      "Antigravity",
      "en",
    );
    expect(readThis.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to read this note",
    );
    expect(readThis.querySelector('[data-testid="own-ask-facts"]')?.textContent).toBe(
      "A step of IncarnaMind’s own.",
    );
    expect(readThis.textContent).not.toContain("incarnamind_note");
    expect(readThis.textContent).not.toContain("set up in Antigravity");

    // Show details starts closed, then reveals Tool name + full input.
    expect(readThis.querySelector('[data-testid="own-ask-value"]')).toBeNull();
    const showBtn = readThis.querySelector('[data-testid="own-ask-show"]') as HTMLButtonElement;
    expect(showBtn).not.toBeNull();
    await act(async () => {
      showBtn.click();
    });
    const detailsText = readThis.querySelector('[data-testid="own-ask-value"]')?.textContent ?? "";
    expect(detailsText).toContain("read_mind");
    expect(detailsText).toContain("mindId: m-1");
    expect(detailsText).toContain("named: true");

    // Unmount and render propose_changes on another named note in EN.
    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const changeOther = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "propose_changes",
        server: SERVER,
        input: [
          { name: "mindId", value: "m-2" },
          { name: "changes", value: '[{"paragraph":"¶0+","text":"Summary"}]' },
        ],
        ourTool: { tool: "propose_changes", target: "Harbour review" },
      }),
      "Antigravity",
      "en",
    );
    expect(changeOther.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to change “Harbour review”",
    );
    expect(changeOther.querySelector('[data-testid="own-ask-facts"]')?.textContent).toBe(
      "A step of IncarnaMind’s own.",
    );

    // Simplified Chinese for read_mind (this note) and create_mind (named).
    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const readZh = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "read_mind",
        server: SERVER,
        input: [{ name: "mindId", value: "m-1" }],
        ourTool: { tool: "read_mind", thisNote: true },
      }),
      "Antigravity",
      "zh-CN",
    );
    expect(readZh.querySelector(".own-ask-headline")?.textContent).toBe("Antigravity 想读这篇笔记");
    expect(readZh.querySelector('[data-testid="own-ask-facts"]')?.textContent).toBe(
      "IncarnaMind 自己的步骤。",
    );
    expect(readZh.textContent).not.toContain("incarnamind_note");

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const createEn = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "create_mind",
        server: SERVER,
        input: [{ name: "title", value: "Weekly summary" }],
        ourTool: { tool: "create_mind", target: "Weekly summary" },
      }),
      "Antigravity",
      "en",
    );
    expect(createEn.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to make a new note “Weekly summary”",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const checkEn = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "check_mind_yourself",
        server: SERVER,
        input: [{ name: "mindId", value: "m-1" }],
        ourTool: { tool: "check_mind_yourself", thisNote: true },
      }),
      "Antigravity",
      "en",
    );
    expect(checkEn.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to check this note",
    );
  });

  it("keeps today's generic tool card for both lookalike cases (our Tool name on another server, and unknown name on our server)", async () => {
    // Lookalike 1: our Tool's name on another server.
    const otherServer = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "read_mind",
        server: "other_server",
        input: [{ name: "mindId", value: "m-1" }],
      }),
      "Antigravity",
      "en",
    );
    expect(otherServer.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to use a tool",
    );
    expect(otherServer.querySelector('[data-testid="own-ask-facts"]')?.textContent).toBe(
      "“read_mind” on “other_server”, set up in Antigravity",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    // Lookalike 2: an unknown name on our own server.
    const unknownTool = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "unknown_tool",
        server: SERVER,
        input: [{ name: "x", value: "1" }],
      }),
      "Antigravity",
      "en",
    );
    expect(unknownTool.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to use a tool",
    );
    expect(unknownTool.querySelector('[data-testid="own-ask-facts"]')?.textContent).toBe(
      `“unknown_tool” on “${SERVER}”, set up in Antigravity`,
    );
  });
});
