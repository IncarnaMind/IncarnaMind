/**
 * Tests for plain-words ask cards on IncarnaMind's own Tools and lookalike protection (#4850).
 */
import { DOMParser } from "linkedom";
import { act, type ComponentType, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AGENT_TOOLS, type NoteAnswered, type NoteQuestion } from "../../src/core/api";
import { actionOfAcpTool } from "../../src/main/acpAsks";
import { actionOfOpenCodeTool } from "../../src/main/opencodeAsks";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { translate } from "../../src/shared/i18n";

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

async function renderCard(
  question: NoteQuestion,
  agent: string,
  language: "en" | "zh-CN" = "en",
  mindId = "m-1",
) {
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
        { question, agent, mindId, conversationId: "c-1" },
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
        ourTool: { tool: "read_mind", mindId: "m-1", thisNote: true, target: "Current draft" },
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
        ourTool: { tool: "read_mind", mindId: "m-1", thisNote: true, target: "Current draft" },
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
        ourTool: {
          tool: "check_mind_yourself",
          mindId: "m-1",
          thisNote: true,
          target: "Current draft",
        },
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

  it("says 'this note' only when the target id matches the note in front (review inputs A & B, plus check_this_note)", async () => {
    // Input A: request on "Composer sync note" ("m-a"), user switches to "Beta letter" ("m-b").
    const actionA: NoteQuestion["action"] = {
      kind: "tool",
      value: "propose_changes",
      server: SERVER,
      input: [{ name: "mindId", value: "m-a" }],
      ourTool: {
        tool: "propose_changes",
        mindId: "m-a",
        thisNote: true,
        target: "Composer sync note",
      },
    };
    const overBeta = await renderCard(makeQuestion(actionA), "Qwen Code", "en", "m-b");
    expect(overBeta.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change “Composer sync note”",
    );
    expect(overBeta.querySelector(".own-ask-headline")?.textContent).not.toContain("this note");

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const overSelf = await renderCard(makeQuestion(actionA), "Qwen Code", "en", "m-a");
    expect(overSelf.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change this note",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    // Input B: propose_changes with unknown target (no input or wrong key mind_id) -> "a note" / "一篇笔记".
    const unknownTarget: NoteQuestion["action"] = {
      kind: "tool",
      value: "propose_changes",
      server: SERVER,
      input: [{ name: "mind_id", value: "m-a" }],
      ourTool: { tool: "propose_changes" },
    };
    const unknownEn = await renderCard(makeQuestion(unknownTarget), "Qwen Code", "en", "m-a");
    expect(unknownEn.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change a note",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const unknownZh = await renderCard(makeQuestion(unknownTarget), "Qwen Code", "zh-CN", "m-a");
    expect(unknownZh.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code 想修改一篇笔记",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    // check_this_note has no mindId input by design: uses the request's note by the same front-note rule.
    const checkThis: NoteQuestion["action"] = {
      kind: "tool",
      value: "check_this_note",
      server: SERVER,
      ourTool: {
        tool: "check_this_note",
        mindId: "m-a",
        thisNote: true,
        target: "Composer sync note",
      },
    };
    const checkOnFront = await renderCard(makeQuestion(checkThis), "Antigravity", "en", "m-a");
    expect(checkOnFront.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to check this note",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const checkAway = await renderCard(makeQuestion(checkThis), "Antigravity", "en", "m-b");
    expect(checkAway.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to check “Composer sync note”",
    );
  });

  it("renders update_canvas as change a page / 修改页面 and emits no double full stop in useAnnounce", async () => {
    const updateEn = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "update_canvas",
        server: SERVER,
        ourTool: { tool: "update_canvas" },
      }),
      "Antigravity",
      "en",
    );
    expect(updateEn.querySelector(".own-ask-headline")?.textContent).toBe(
      "Antigravity wants to change a page",
    );

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const updateZh = await renderCard(
      makeQuestion({
        kind: "tool",
        value: "update_canvas",
        server: SERVER,
        ourTool: { tool: "update_canvas" },
      }),
      "Antigravity",
      "zh-CN",
    );
    expect(updateZh.querySelector(".own-ask-headline")?.textContent).toBe("Antigravity 想修改页面");

    await act(() => root?.unmount());
    root = null;
    container?.remove();

    const { useAnnounce } = await import("../../src/renderer/src/components/noteAsk/OwnAsk");
    const { useAppStore } = await import("../../src/renderer/src/store");
    let announced = "";
    function Probe({ q }: { q: NoteQuestion }) {
      announced = useAnnounce(q, "Antigravity", "m-1");
      return null;
    }
    const q = makeQuestion({
      kind: "tool",
      value: "propose_changes",
      server: SERVER,
      ourTool: { tool: "propose_changes", mindId: "m-1", thisNote: true, target: "Draft" },
    });
    for (const language of ["en", "zh-CN"] as const) {
      useAppStore.setState({ settings: { language } } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(createElement(Probe, { q }));
      });
      expect(announced, language).not.toContain("..");
      expect(announced, language).not.toContain("。。");
      await act(() => root?.unmount());
      root = null;
      container?.remove();
    }
  });

  it("renders every IncarnaMind Tool in the negative for deny, stopped, refused and closed in EN and zh-CN with no past-tense words", async () => {
    const { OwnStepText } = await import("../../src/renderer/src/components/noteAsk/OwnStepText");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const endings: readonly NoteAnswered[] = ["deny", "stopped", "refused", "closed"];
    const enPastTense =
      /\b(Changed|Read|Searched|Added|Made|Checked|Saved|Looked|Organized|Worked|Showed|Updated)\b/;
    const zhPastTense = /了/;

    for (const language of ["en", "zh-CN"] as const) {
      useAppStore.setState({ settings: { language } } as never);
      for (const tool of AGENT_TOOLS) {
        const ourTool =
          tool === "propose_changes" ||
          tool === "read_mind" ||
          tool === "check_mind" ||
          tool === "check_this_note" ||
          tool === "check_mind_yourself"
            ? { tool, mindId: "m-1", thisNote: true as const, target: "Harbour review" }
            : tool === "search"
              ? { tool, target: "salary" }
              : { tool };
        for (const by of endings) {
          container = document.createElement("div");
          document.body.append(container);
          root = createRoot(container);
          await act(async () => {
            root?.render(
              createElement(OwnStepText, {
                action: { kind: "tool", value: tool, server: SERVER, ourTool },
                by,
                frontMindId: "m-1",
                className: "step",
              }),
            );
          });
          const text = container.querySelector(".own-step-fixed")?.textContent ?? "";
          if (language === "en") {
            expect(text, `${language} ${tool} ${by}`).toMatch(/^Didn’t /);
            expect(text, `${language} ${tool} ${by}`).not.toMatch(enPastTense);
          } else {
            expect(text, `${language} ${tool} ${by}`).toMatch(/^未/);
            expect(text, `${language} ${tool} ${by}`).not.toMatch(zhPastTense);
          }
          await act(() => root?.unmount());
          root = null;
          container?.remove();
        }
      }
    }

    // Check concrete examples from the spec, including away-from-front note naming and search query.
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);
    const { ourToolStepText } = await import(
      "../../src/renderer/src/components/noteAsk/ownToolCardWords"
    );
    expect(
      ourToolStepText(
        tEn,
        { tool: "propose_changes", mindId: "m-1", thisNote: true, target: "Composer sync note" },
        "didnt",
        "m-1",
      ),
    ).toBe("Didn’t change this note");
    expect(
      ourToolStepText(
        tEn,
        { tool: "propose_changes", mindId: "m-1", thisNote: true, target: "Composer sync note" },
        "didnt",
        "m-2",
      ),
    ).toBe("Didn’t change “Composer sync note”");
    expect(ourToolStepText(tEn, { tool: "search", target: "salary" }, "didnt", "m-1")).toBe(
      "Didn’t search your Documents for “salary”",
    );
    expect(
      ourToolStepText(
        tZh,
        { tool: "propose_changes", mindId: "m-1", thisNote: true, target: "Harbour review" },
        "didnt",
        "m-1",
      ),
    ).toBe("未修改这篇笔记");
    expect(ourToolStepText(tZh, { tool: "search", target: "salary" }, "didnt", "m-1")).toBe(
      "未在你的文档中搜索“salary”",
    );
    expect(ourToolStepText(tEn, { tool: "update_canvas" }, "didnt", "m-1")).toBe(
      "Didn’t change a page",
    );
    expect(ourToolStepText(tZh, { tool: "update_canvas" }, "didnt", "m-1")).toBe("未修改页面");
  });

  // protects=failed own-Tool steps (allowed then refused by us, or allowed then request fails before tool call) render neutral Asked to / 请求 wording instead of past tense, while a read that succeeded in a later-failed request keeps past tense and denied keeps Didn’t / 未, across known front, named, and untitled notes in EN and zh-CN; fails_when=StepLine fails to pass failure to OwnStepText or failed own-Tool steps claim a change was made
  it("renders failed own-Tool steps neutrally, keeps completed reads past-tense, and keeps denied negative in EN and zh-CN", async () => {
    const { StepLine } = await import("../../src/renderer/src/components/noteAsk/StepRows");
    const { FrontMindContext } = await import(
      "../../src/renderer/src/components/noteAsk/OwnStepText"
    );
    const { createNoteRunSteps } = await import("../../src/core/agents/noteRunSteps");
    const { useAppStore } = await import("../../src/renderer/src/store");
    type Step = Parameters<typeof StepLine>[0]["step"];

    const renderStep = async (step: Step, language: "en" | "zh-CN", frontMindId = "m-front") => {
      useAppStore.setState({ settings: { language } } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(
            FrontMindContext.Provider,
            { value: frontMindId },
            createElement(StepLine, { step, going: false }),
          ),
        );
      });
      const text = container.querySelector('[data-testid="own-step"]')?.textContent ?? "";
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
      return text;
    };

    const noteShapes = [
      {
        label: "known front note",
        ourTool: (tool: "propose_changes" | "read_mind") => ({
          tool,
          mindId: "m-front",
          thisNote: true as const,
          target: "Budget note",
        }),
        enFailed: "Asked to change this note · allowed once",
        zhFailed: "请求修改这篇笔记 · 已允许一次",
        enRead: "Read “Budget note” · allowed once",
        zhRead: "读了“Budget note” · 已允许一次",
        enDenied: "Didn’t change this note · denied",
        zhDenied: "未修改这篇笔记 · 已拒绝",
      },
      {
        label: "named other note",
        ourTool: (tool: "propose_changes" | "read_mind") => ({
          tool,
          mindId: "m-other",
          target: "Budget note",
        }),
        enFailed: "Asked to change “Budget note” · allowed once",
        zhFailed: "请求修改“Budget note” · 已允许一次",
        enRead: "Read “Budget note” · allowed once",
        zhRead: "读了“Budget note” · 已允许一次",
        enDenied: "Didn’t change “Budget note” · denied",
        zhDenied: "未修改“Budget note” · 已拒绝",
      },
      {
        label: "untitled note",
        ourTool: (tool: "propose_changes" | "read_mind") => ({ tool }),
        enFailed: "Asked to change a note · allowed once",
        zhFailed: "请求修改一篇笔记 · 已允许一次",
        enRead: "Read the note · allowed once",
        zhRead: "读了笔记 · 已允许一次",
        enDenied: "Didn’t change a note · denied",
        zhDenied: "未修改一篇笔记 · 已拒绝",
      },
    ] as const;

    for (const shape of noteShapes) {
      // 1. Allowed once, then refused by IncarnaMind (step.failed === true).
      const refusedStep: Step = {
        kind: "own",
        action: {
          kind: "tool",
          value: "propose_changes",
          server: SERVER,
          ourTool: shape.ourTool("propose_changes"),
        },
        by: "once",
        failed: true,
      };
      expect(await renderStep(refusedStep, "en"), `refused en ${shape.label}`).toBe(shape.enFailed);
      expect(await renderStep(refusedStep, "zh-CN"), `refused zh ${shape.label}`).toBe(
        shape.zhFailed,
      );

      // 2. Allowed once, then request fails before the Tool is called (settled as failed while going).
      const runSteps = createNoteRunSteps();
      const goingBeforeFail: Step[] = [
        {
          kind: "own",
          action: {
            kind: "tool",
            value: "propose_changes",
            server: SERVER,
            ourTool: shape.ourTool("propose_changes"),
          },
          by: "once",
          going: true,
        },
      ];
      runSteps.settle(goingBeforeFail, "failed");
      expect(
        await renderStep(goingBeforeFail[0] as Step, "en"),
        `early-fail en ${shape.label}`,
      ).toBe(shape.enFailed);
      expect(
        await renderStep(goingBeforeFail[0] as Step, "zh-CN"),
        `early-fail zh ${shape.label}`,
      ).toBe(shape.zhFailed);

      // 3. A read that completed before the request failed later keeps past tense.
      const readBeforeFail: Step[] = [
        {
          kind: "own",
          action: {
            kind: "tool",
            value: "read_mind",
            server: SERVER,
            ourTool: shape.ourTool("read_mind"),
          },
          by: "once",
        },
      ];
      runSteps.settle(readBeforeFail, "failed");
      expect(await renderStep(readBeforeFail[0] as Step, "en"), `read en ${shape.label}`).toBe(
        shape.enRead,
      );
      expect(await renderStep(readBeforeFail[0] as Step, "zh-CN"), `read zh ${shape.label}`).toBe(
        shape.zhRead,
      );

      // 4. Denied keeps Didn't / 未 even if failed were set.
      const deniedStep: Step = {
        kind: "own",
        action: {
          kind: "tool",
          value: "propose_changes",
          server: SERVER,
          ourTool: shape.ourTool("propose_changes"),
        },
        by: "deny",
      };
      expect(await renderStep(deniedStep, "en"), `denied en ${shape.label}`).toBe(shape.enDenied);
      expect(await renderStep(deniedStep, "zh-CN"), `denied zh ${shape.label}`).toBe(
        shape.zhDenied,
      );
    }

    // Non-ourTool steps that were allowed and then failed also use neutral wording (#4862).
    const failedFileWrite: Step = {
      kind: "own",
      action: { kind: "write", value: "report.docx" },
      by: "once",
      failed: true,
    };
    expect(await renderStep(failedFileWrite, "en")).toBe(
      "Asked to write report.docx · allowed once",
    );
    expect(await renderStep(failedFileWrite, "zh-CN")).toBe("请求写入 report.docx · 已允许一次");

    const failedFileChange: Step = {
      kind: "own",
      action: { kind: "change", value: "notes.md" },
      by: "once",
      failed: true,
    };
    expect(await renderStep(failedFileChange, "en")).toBe(
      "Asked to change notes.md · allowed once",
    );
    expect(await renderStep(failedFileChange, "zh-CN")).toBe("请求修改 notes.md · 已允许一次");

    const failedCommand: Step = {
      kind: "own",
      action: { kind: "command", value: "python3 totals.py", description: "Verify totals" },
      by: "once",
      failed: true,
    };
    expect(await renderStep(failedCommand, "en")).toBe(
      "Couldn’t finish: Verify totals · allowed once",
    );
    expect(await renderStep(failedCommand, "zh-CN")).toBe("未能完成：Verify totals · 已允许一次");

    // A succeeded Good note keeps past tense (once and always) in EN and zh-CN alongside a refused Bad note (#4862).
    const goodOnce: Step = {
      kind: "own",
      action: {
        kind: "tool",
        value: "propose_changes",
        server: SERVER,
        ourTool: { tool: "propose_changes", mindId: "m-good", target: "Good note" },
      },
      by: "once",
    };
    const goodAlways: Step = { ...goodOnce, by: "suggested" };
    expect(await renderStep(goodOnce, "en")).toBe("Changed “Good note” · allowed once");
    expect(await renderStep(goodOnce, "zh-CN")).toBe("修改了“Good note” · 已允许一次");
    expect(await renderStep(goodAlways, "en")).toBe(
      "Changed “Good note” · allowed, not asked again",
    );
    expect(await renderStep(goodAlways, "zh-CN")).toBe("修改了“Good note” · 已允许，不再询问");
  });

  // protects=#4862 items 1, 4, 5, 6: multi-Document read ask cards name the first and how many more (EN/ZH), screen-reader announce matches card heading instead of "Changing ...", update_canvas steps say "Changing a page" while running and after allowed, and renaming a note updates an open ask card live; fails_when=any of these regressions occurs
  it("handles multi-Document reads, heading-matched announce, update_canvas step wording, and live note renames (#4862)", async () => {
    const { QuestionCard, useAnnounce } = await import(
      "../../src/renderer/src/components/noteAsk/OwnAsk"
    );
    const { StepLine } = await import("../../src/renderer/src/components/noteAsk/StepRows");
    const { FrontMindContext } = await import(
      "../../src/renderer/src/components/noteAsk/OwnStepText"
    );
    const { useAppStore } = await import("../../src/renderer/src/store");
    type Step = Parameters<typeof StepLine>[0]["step"];

    // 1. Multi-Document read_passages ask card in EN and zh-CN.
    const multiDocQuestion = (more: number): NoteQuestion => ({
      id: `q-multi-${more}`,
      action: {
        kind: "tool",
        value: "read_passages",
        server: SERVER,
        ourTool: { tool: "read_passages", target: "Lease", more },
      },
      answers: ["once", "deny"],
      suggested: [],
      forRequest: [],
    });
    for (const [language, more, expected] of [
      ["en", 1, "Qwen Code wants to read “Lease” and 1 more"],
      ["en", 2, "Qwen Code wants to read “Lease” and 2 more"],
      ["zh-CN", 1, "Qwen Code 想读“Lease”和另外 1 个文档"],
      ["zh-CN", 2, "Qwen Code 想读“Lease”和另外 2 个文档"],
    ] as const) {
      useAppStore.setState({ settings: { language }, minds: [] } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(QuestionCard, {
            conversationId: "conv-1",
            agent: "Qwen Code",
            mindId: "m-front",
            question: multiDocQuestion(more),
          }),
        );
      });
      expect(container.querySelector(".own-ask-headline")?.textContent).toBe(expected);
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
    }

    // 4. Screen-reader announcement says what the card's heading says, not "Changing “Alpha”".
    const editAlpha: NoteQuestion = {
      id: "q-alpha",
      action: {
        kind: "tool",
        value: "propose_changes",
        server: SERVER,
        ourTool: { tool: "propose_changes", mindId: "m-alpha", target: "Alpha" },
      },
      answers: ["once", "deny"],
      suggested: [],
      forRequest: [],
    };
    let heardEn = "";
    let heardZh = "";
    function AnnounceProbe({ q, onHeard }: { q: NoteQuestion; onHeard: (s: string) => void }) {
      onHeard(useAnnounce(q, "Qwen Code", "m-front"));
      return null;
    }
    for (const language of ["en", "zh-CN"] as const) {
      useAppStore.setState({ settings: { language }, minds: [] } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(AnnounceProbe, {
            q: editAlpha,
            onHeard: (s) => {
              if (language === "en") heardEn = s;
              else heardZh = s;
            },
          }),
        );
      });
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
    }
    expect(heardEn).toContain("Qwen Code wants to change “Alpha”.");
    expect(heardEn).not.toContain("Changing “Alpha”");
    expect(heardZh).toContain("Qwen Code 想修改“Alpha”。");
    expect(heardZh).not.toContain("正在修改");

    // 5. update_canvas step says "Changing a page" / "正在修改页面" while running and after allowed.
    const renderStep = async (step: Step, going: boolean, language: "en" | "zh-CN") => {
      useAppStore.setState({ settings: { language }, minds: [] } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(
            FrontMindContext.Provider,
            { value: "m-front" },
            createElement(StepLine, { step, going }),
          ),
        );
      });
      const text = container.textContent ?? "";
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
      return text;
    };
    const updateCanvasRunning: Step = {
      kind: "own",
      action: {
        kind: "tool",
        value: "update_canvas",
        server: SERVER,
        ourTool: { tool: "update_canvas" },
      },
      by: "once",
      going: true,
    };
    const updateCanvasDone: Step = {
      kind: "own",
      action: {
        kind: "tool",
        value: "update_canvas",
        server: SERVER,
        ourTool: { tool: "update_canvas" },
      },
      by: "once",
    };
    const updateCanvasCallGoing: Step = {
      kind: "call",
      tool: "update_canvas",
      summary: "",
      going: true,
    };
    const updateCanvasCallDone: Step = {
      kind: "call",
      tool: "update_canvas",
      summary: "",
      done: true,
    };
    expect(await renderStep(updateCanvasRunning, true, "en")).toBe(
      "Changing a page · allowed once",
    );
    expect(await renderStep(updateCanvasRunning, true, "zh-CN")).toBe("正在修改页面 · 已允许一次");
    expect(await renderStep(updateCanvasDone, false, "en")).toBe("Changed a page · allowed once");
    expect(await renderStep(updateCanvasDone, false, "zh-CN")).toBe("修改了页面 · 已允许一次");
    expect(await renderStep(updateCanvasCallGoing, true, "en")).toBe("Changing a page");
    expect(await renderStep(updateCanvasCallDone, false, "en")).toBe("Changed a page");

    // 6. Renaming a note while its ask card is open updates the heading immediately (named and untitled).
    useAppStore.setState({
      settings: { language: "en" },
      minds: [
        { id: "m-alpha", title: "Alpha" },
        { id: "m-untitled", title: "" },
      ],
    } as never);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(QuestionCard, {
          conversationId: "conv-1",
          agent: "Qwen Code",
          mindId: "m-front",
          question: editAlpha,
        }),
      );
    });
    expect(container.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change “Alpha”",
    );
    await act(async () => {
      useAppStore.setState({
        minds: [
          { id: "m-alpha", title: "Beta" },
          { id: "m-untitled", title: "Named now" },
        ],
      } as never);
    });
    expect(container.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change “Beta”",
    );
    await act(async () => {
      root?.render(
        createElement(QuestionCard, {
          conversationId: "conv-1",
          agent: "Qwen Code",
          mindId: "m-front",
          question: {
            ...editAlpha,
            id: "q-untitled",
            action: {
              kind: "tool",
              value: "propose_changes",
              server: SERVER,
              ourTool: { tool: "propose_changes", mindId: "m-untitled" },
            },
          },
        }),
      );
    });
    expect(container.querySelector(".own-ask-headline")?.textContent).toBe(
      "Qwen Code wants to change “Named now”",
    );
    await act(() => root?.unmount());
    root = null;
    container.remove();
    container = null;
  });

  // protects=#4887: a failed step of the AI's own says "Asked to …" only when the User was asked (by is set); when nobody was asked (by is undefined), it reads "Didn’t …" / "未…" in en and zh-CN; fails_when=an unasked failed step says "Asked to write …" or "请求写入 …"
  it("says 'Asked to …' on a failed step only when the User was asked (#4887)", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { FrontMindContext } = await import(
      "../../src/renderer/src/components/noteAsk/OwnStepText"
    );
    const { StepLine } = await import("../../src/renderer/src/components/noteAsk/StepRows");
    type OwnStep = Extract<Parameters<typeof StepLine>[0]["step"], { kind: "own" }>;

    const renderStep = async (step: OwnStep, language: "en" | "zh-CN") => {
      useAppStore.setState({ settings: { language }, minds: [] } as never);
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(
            FrontMindContext.Provider,
            { value: "m-front" },
            createElement(StepLine, { step, going: false }),
          ),
        );
      });
      const text = container.textContent ?? "";
      await act(() => root?.unmount());
      root = null;
      container.remove();
      container = null;
      return text;
    };

    const unaskedFailedWrite: OwnStep = {
      kind: "own",
      action: { kind: "write", value: "notes.txt" },
      failed: true,
    };
    expect(await renderStep(unaskedFailedWrite, "en")).toBe("Didn’t write notes.txt");
    expect(await renderStep(unaskedFailedWrite, "zh-CN")).toBe("未写入 notes.txt");

    const askedFailedWrite: OwnStep = {
      kind: "own",
      action: { kind: "write", value: "notes.txt" },
      by: "once",
      failed: true,
    };
    expect(await renderStep(askedFailedWrite, "en")).toBe(
      "Asked to write notes.txt · allowed once",
    );
    expect(await renderStep(askedFailedWrite, "zh-CN")).toBe("请求写入 notes.txt · 已允许一次");

    const unaskedFailedOurTool: OwnStep = {
      kind: "own",
      action: {
        kind: "tool",
        value: "propose_changes",
        server: SERVER,
        ourTool: { tool: "propose_changes", mindId: "m-front", thisNote: true },
      },
      failed: true,
    };
    expect(await renderStep(unaskedFailedOurTool, "en")).toBe("Didn’t change this note");
    expect(await renderStep(unaskedFailedOurTool, "zh-CN")).toBe("未修改这篇笔记");
  });
});
