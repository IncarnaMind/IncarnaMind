/**
 * Asserts the live Transcript 60-minute script-cost fix at its real call sites inside TranscriptView
 * (with 600 turns rendered, appending 1 line re-renders a bounded number of turns and calls
 * Intl.Segmenter a bounded number of times), and asserts live Find does not yank scroll on arrival.
 */
import { DOMParser } from "linkedom";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Document, Meeting } from "../../src/core/api";
import * as handlesModule from "../../src/renderer/src/commands/handles";
import type { ViewerTarget } from "../../src/renderer/src/store";
import * as citedAreaModule from "../../src/renderer/src/viewer/citedArea";
import {
  type LineAnchors,
  useLineAnchor,
  useLineAnchors,
} from "../../src/renderer/src/viewer/lineAnchors";
import { findTranscriptMatches } from "../../src/renderer/src/viewer/transcriptFind";
import type { PartRow } from "../../src/renderer/src/viewer/transcriptTurnRows";
import * as transcriptWordsModule from "../../src/renderer/src/viewer/transcriptWords";
import { wordPieces } from "../../src/renderer/src/viewer/transcriptWords";
import * as speakersModule from "../../src/shared/speakers";
import { withLineSplit } from "../../src/shared/speakers";

let servedVtt = "WEBVTT\n";

class FileRequest {
  status = 200;
  responseType = "";
  response: ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  send() {
    this.response = new TextEncoder().encode(servedVtt).buffer as ArrayBuffer;
    queueMicrotask(() => this.onload?.());
  }
  abort() {}
}

function vttTime(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
  const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${h}:${m}:${s}.000`;
}

function makeVtt(count: number): string {
  const lines = ["WEBVTT", ""];
  for (let i = 0; i < count; i++) {
    const startMs = i * 6_000;
    const endMs = startMs + 4_000;
    const speaker = i % 2 === 0 ? "Me" : "Them";
    lines.push(
      `${vttTime(startMs)} --> ${vttTime(endMs)}`,
      `<v ${speaker}>Turn number ${i + 1} discusses Rotterdam roof budget item ${i + 1}.`,
      "",
    );
  }
  return lines.join("\n");
}

function liveMeeting(lines: number): Meeting {
  return {
    id: "meeting-600",
    mindId: "mind-600",
    status: "recording",
    startedAt: "2026-10-14T09:00:00.000Z",
    stoppedAt: null,
    durationMs: lines * 6_000,
    systemAudio: true,
    microphonePausedAtMs: null,
    systemAudioState: "recording",
    systemAudioProblem: null,
    transcript: {
      state: "live",
      documentId: "doc-600",
      lines,
      problem: null,
      route: "local",
      caughtUp: true,
      behindMs: 0,
      modelDownload: null,
      lastSpeechAtMs: lines * 6_000,
    },
    fill: null,
    audio: { kept: true, expiresAt: null, deletedAt: null, keptUntilDeleted: false },
    templateId: null,
    summaryRoute: null,
    calendarEventId: null,
    calendarTitle: null,
    attendees: [],
  } as unknown as Meeting;
}

function transcriptDoc(version: string): Document {
  return {
    id: "doc-600",
    name: "Transcript · 60m Call",
    title: null,
    kind: "transcript",
    status: "ready",
    fileStatus: "available",
    meetingMindId: "mind-600",
    contentHash: version,
    speakers: null,
  } as unknown as Document;
}

const TARGET: ViewerTarget = { documentId: "doc-600", request: 1 };

let root: Root | null = null;
let container: HTMLElement;

beforeEach(() => {
  servedVtt = "WEBVTT\n";
  const dom = new DOMParser().parseFromString(
    "<!doctype html><html><body></body></html>",
    "text/html",
  );
  const view = dom.defaultView;
  const bridge = new Proxy(
    { on: () => () => undefined },
    {
      get: (each, name) => {
        if (name === "on") return each.on;
        if (name === "listApprovalRequests" || name === "listUserQuestions") {
          return () => Promise.resolve([]);
        }
        return () => Promise.resolve(undefined);
      },
    },
  );
  Object.assign(view, {
    incarnamind: bridge,
    incarnamindFiles: bridge,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  const globals: Record<string, unknown> = {
    document: dom,
    window: view,
    HTMLElement: view.HTMLElement,
    Element: view.Element,
    Event: view.Event,
    Node: view.Node,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: view.MutationObserver,
    requestAnimationFrame: (run: () => void) => {
      run();
      return 0;
    },
    cancelAnimationFrame: () => undefined,
    navigator: { platform: "Linux", languages: ["en"] },
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    XMLHttpRequest: FileRequest,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value);
  container = dom.createElement("div", {}) as HTMLElement;
  dom.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => root?.unmount());
    root = null;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe("Transcript 60-minute live rendering cost and Find", () => {
  test("refreshing live lines keeps the split command without retaining each old line list", async () => {
    const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");
    const handle = vi.spyOn(handlesModule, "useHandle");
    const document = transcriptDoc("v2");
    servedVtt = makeVtt(2);
    await act(async () => {
      useMeetings.setState({ meetings: [liveMeeting(2)] });
      root?.render(createElement(TranscriptView, { document, target: TARGET }));
    });
    await flush();
    const command = handle.mock.calls.at(-1)?.[1] as { split?: () => unknown } | undefined;
    servedVtt = makeVtt(3);
    document.contentHash = "v3";
    await act(async () => {
      root?.render(createElement(TranscriptView, { document, target: TARGET }));
    });
    await flush();
    expect(container.textContent).toContain("Turn number 3");
    expect((handle.mock.calls.at(-1)?.[1] as { split?: () => unknown } | undefined)?.split).toBe(
      command?.split,
    );
  });
  test("a live refresh keeps the citation reader while it sees the newest transcript", async () => {
    const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");
    const cited = vi.spyOn(citedAreaModule, "useCitedArea");
    const target = { ...TARGET, pageFrom: 1 };
    servedVtt = makeVtt(2);
    await act(async () => {
      useMeetings.setState({ meetings: [liveMeeting(2)] });
      root?.render(createElement(TranscriptView, { document: transcriptDoc("v2"), target }));
    });
    await flush();
    const reader = cited.mock.calls.at(-1)?.[1];
    servedVtt = makeVtt(3);
    await act(async () => {
      useMeetings.setState({ meetings: [liveMeeting(3)] });
      root?.render(createElement(TranscriptView, { document: transcriptDoc("v3"), target }));
    });
    await flush();
    expect(container.textContent).toContain("Turn number 3");
    expect(cited.mock.calls.at(-1)?.[1]).toBe(reader);
    expect(reader?.({ kind: "lines" })).toHaveLength(3);
  });
  // protects=appending 1 live line to a 600-turn TranscriptView re-renders a bounded number of TranscriptTurn rows and segments only the new line instead of all 600; fails_when=memo(TranscriptTurn), reuseUnchangedTurns, stable callbacks, or wordPieces caching is removed at its call site
  test("appending 1 line to a 600-turn TranscriptView re-renders <= 2 turns and segments <= 2 lines", async () => {
    const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");

    servedVtt = makeVtt(600);
    await act(async () => {
      useMeetings.setState({ meetings: [liveMeeting(600)] });
      root?.render(
        createElement(TranscriptView, {
          document: transcriptDoc("v600"),
          target: TARGET,
        }),
      );
    });
    await flush();
    expect(container.querySelectorAll('[data-testid="transcript-turn"]')).toHaveLength(600);
    expect(container.querySelectorAll("[data-turn-group]")).toHaveLength(12);

    const segmentSpy = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const speakerSpy = vi.spyOn(speakersModule, "shownSpeaker");
    const piecesSpy = vi.spyOn(transcriptWordsModule, "piecesBetween");
    segmentSpy.mockClear();
    speakerSpy.mockClear();

    servedVtt = makeVtt(601);
    const updated = liveMeeting(601);
    await act(async () => {
      useMeetings.setState({ meetings: [updated] });
      root?.render(
        createElement(TranscriptView, {
          document: transcriptDoc("v601"),
          target: TARGET,
        }),
      );
    });
    await flush();

    expect(container.querySelectorAll('[data-testid="transcript-turn"]')).toHaveLength(601);
    expect(segmentSpy.mock.calls.length).toBeLessThanOrEqual(2);
    expect(speakerSpy.mock.calls.length).toBeLessThanOrEqual(2);
    expect(piecesSpy.mock.calls.length).toBeLessThanOrEqual(2);

    piecesSpy.mockClear();
    servedVtt = makeVtt(601).replace("roof budget item 3.", "revised budget item 3.");
    await act(async () => {
      root?.render(
        createElement(TranscriptView, { document: transcriptDoc("v601-edit"), target: TARGET }),
      );
    });
    await flush();
    expect(container.textContent).toContain("revised budget item 3.");
    expect(piecesSpy.mock.calls.length).toBeLessThanOrEqual(2);

    piecesSpy.mockClear();
    const text = "Turn number 1 discusses Rotterdam roof budget item 1.";
    const speakers = withLineSplit(
      null,
      { startMs: 0, endMs: 4000, text, label: "Me" },
      "Turn number 1 ".length,
      2000,
      [{ startMs: 0, label: "Me" }],
    );
    await act(async () => {
      root?.render(
        createElement(TranscriptView, {
          document: { ...transcriptDoc("v601-edit"), speakers },
          target: TARGET,
        }),
      );
    });
    await flush();
    const lines = container.querySelectorAll('[data-testid="transcript-line"]');
    expect(lines).toHaveLength(602);
    expect(lines[0]?.textContent).toBe("Turn number 1");
    expect(lines[1]?.textContent).toBe("discusses Rotterdam roof budget item 1.");
    expect(piecesSpy.mock.calls.length).toBeLessThanOrEqual(2);
  });

  // protects=a live Transcript part is one text run, so a turn adds no element per word (Chromium walks every layout object after each layout, so each one slowed every arriving line, #4351), Pause and Resume leave every line's nodes where they are, the jump-to-live button stays in the page, hidden, while it records (its coming and going restyled the whole Transcript, #4351), and the words come back once the Meeting stops and go again when it records more; fails_when=a live part renders a [data-word] element again, a live turn's text differs from the cue's, Pause or Resume replaces a line's text node, the jump button leaves the page while the view follows the newest line, or a stopped Meeting's Transcript loses its word elements (play from a word, split at a word)
  test("a live part is one text run, pausing keeps it, and a stopped Meeting's words are elements", async () => {
    const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");

    const recording = liveMeeting(600);
    servedVtt = makeVtt(600);
    await act(async () => {
      useMeetings.setState({ meetings: [recording] });
      root?.render(
        createElement(TranscriptView, { document: transcriptDoc("v600"), target: TARGET }),
      );
    });
    await flush();
    expect(container.querySelector('[data-testid="transcript-live"]')).not.toBeNull();
    const turns = container.querySelectorAll('[data-testid="transcript-turn"]');
    expect(turns).toHaveLength(600);
    expect(container.querySelectorAll("[data-word]")).toHaveLength(0);
    const lines = container.querySelectorAll('[data-testid="transcript-line"]');
    expect(lines[0]?.textContent).toContain(
      "Turn number 1 discusses Rotterdam roof budget item 1.",
    );
    expect(lines[599]?.textContent).toContain(
      "Turn number 600 discusses Rotterdam roof budget item 600.",
    );
    const elementsPerTurn = container.querySelectorAll("*").length / 600;
    expect(elementsPerTurn).toBeLessThanOrEqual(14);
    const jump = container.querySelector('[data-testid="transcript-follow"]');
    expect(jump?.hasAttribute("hidden")).toBe(true);

    const firstText = lines[0]?.querySelector("span")?.firstChild;
    expect(firstText?.nodeType).toBe(3);
    const withStatus = (status: "paused" | "recording" | "stopped"): Meeting =>
      ({
        ...recording,
        status,
        stoppedAt: status === "stopped" ? "2026-10-14T10:00:00.000Z" : null,
        transcript: { ...recording.transcript, state: status === "stopped" ? "saved" : "live" },
      }) as unknown as Meeting;
    for (const status of ["paused", "recording"] as const) {
      await act(async () => {
        useMeetings.setState({ meetings: [withStatus(status)] });
      });
      await flush();
      expect(container.querySelectorAll("[data-word]")).toHaveLength(0);
      expect(container.querySelector('[data-testid="transcript-line"] span')?.firstChild).toBe(
        firstText,
      );
      expect(container.querySelector('[data-testid="transcript-follow"]')).toBe(jump);
    }

    await act(async () => {
      useMeetings.setState({ meetings: [withStatus("stopped")] });
    });
    await flush();
    expect(container.querySelectorAll("[data-word]").length).toBeGreaterThan(600 * 5);
    expect(
      container.querySelector('[data-testid="transcript-follow"]')?.hasAttribute("hidden"),
    ).toBe(true);
    expect(container.querySelectorAll('[data-testid="transcript-line"]')[0]?.textContent).toContain(
      "Turn number 1 discusses Rotterdam roof budget item 1.",
    );

    await act(async () => {
      useMeetings.setState({ meetings: [withStatus("recording")] });
    });
    await flush();
    expect(container.querySelectorAll("[data-word]")).toHaveLength(0);
    expect(container.querySelectorAll('[data-testid="transcript-line"]')[0]?.textContent).toContain(
      "Turn number 1 discusses Rotterdam roof budget item 1.",
    );
  });

  // protects=whatever is anchored in a Transcript line's text is put back once when the lines change form, a mark before a range, and not when the form stays or once the anchor has unmounted (#4351); fails_when=an anchor registered with useLineAnchor is missed on a flip, put back out of order, or put back when nothing changed
  test("what is anchored in the lines is put back once for each change of form, marks first", async () => {
    const listEl = document.createElement("ol") as unknown as HTMLOListElement;
    const calls: string[] = [];
    function Ranges({ anchors }: { anchors: LineAnchors }) {
      useLineAnchor(anchors, "ranges", () => calls.push("ranges"));
      return null;
    }
    function Marks({ anchors }: { anchors: LineAnchors }) {
      useLineAnchor(anchors, "marks", () => calls.push("marks"));
      return null;
    }
    function Harness({ form, ranges }: { form: string; ranges: boolean }) {
      const anchors = useLineAnchors({ current: listEl }, form);
      return createElement(
        Fragment,
        null,
        ranges ? createElement(Ranges, { anchors }) : null,
        createElement(Marks, { anchors }),
      );
    }
    const show = async (form: string, ranges: boolean) => {
      await act(async () => {
        root?.render(createElement(Harness, { form, ranges }));
      });
    };

    await show("text", true);
    await show("text", true);
    expect(calls).toEqual([]);
    await show("words", true);
    expect(calls).toEqual(["marks", "ranges"]);
    await show("words", true);
    expect(calls).toEqual(["marks", "ranges"]);
    await show("text", false);
    expect(calls).toEqual(["marks", "ranges", "marks"]);
  });

  // protects=findTranscriptMatches matches English and Chinese case-insensitively and ignores blank queries; fails_when=substring search misses repeated hits or Chinese text
  test("findTranscriptMatches finds case-insensitive English and Chinese matches across lines", () => {
    const row = (startMs: number, endMs: number, speaker: string, text: string): PartRow => ({
      id: `${startMs}-${endMs}-${speaker}`,
      cue: { startMs, endMs, speaker, text },
      part: { at: 0, lineMs: startMs, startMs, endMs, text, label: speaker },
      pieces: [...wordPieces(text, "en")],
    });
    const parts = [
      row(0, 3000, "Me", "Rotterdam solar roof reduced Rotterdam electricity use."),
      row(3000, 6000, "Them", "鹿特丹中心屋顶光伏改造完成。"),
    ];
    expect(findTranscriptMatches(parts, "")).toEqual([]);
    expect(findTranscriptMatches(parts, "   ")).toEqual([]);
    expect(findTranscriptMatches(parts, "rotterdam")).toEqual([
      { lineId: "0-3000-Me", start: 0, end: 9 },
      { lineId: "0-3000-Me", start: 29, end: 38 },
    ]);
    expect(findTranscriptMatches(parts, "鹿特丹中心")).toEqual([
      { lineId: "3000-6000-Them", start: 0, end: 5 },
    ]);
  });

  // protects=Find on a live Transcript does not yank scroll back to the active match when new lines arrive, scrolling only on query or step changes; fails_when=live line arrival triggers scroller.scrollTop adjustment
  test("live Find does not pull scroll back when new lines arrive", async () => {
    const { useTranscriptFind } = await import("../../src/renderer/src/viewer/transcriptFind");
    const onNavigate = vi.fn();
    const listEl = document.createElement("ol") as unknown as HTMLOListElement;
    const scrollerEl = document.createElement("div") as unknown as HTMLDivElement;
    // linkedom's createRange lacks setStart/setEnd/getBoundingClientRect; provide a minimal stub.
    Object.defineProperty(document, "createRange", {
      configurable: true,
      value: () => {
        let startNode: Node | null = null;
        return {
          setStart(node: Node) {
            startNode = node;
          },
          setEnd() {},
          getBoundingClientRect() {
            const parent = startNode?.parentElement;
            return parent
              ? parent.getBoundingClientRect()
              : { top: 0, bottom: 20, height: 20, left: 0, right: 300, width: 300 };
          },
        };
      },
    });
    scrollerEl.scrollTop = 0;
    Object.defineProperty(scrollerEl, "getBoundingClientRect", {
      value: () => ({ top: 0, bottom: 200, height: 200, left: 0, right: 400, width: 400 }),
    });
    const addLineDom = (id: string, text: string, top: number) => {
      const span = document.createElement("span");
      span.dataset.line = id;
      span.textContent = text;
      Object.defineProperty(span, "getBoundingClientRect", {
        value: () => ({ top, bottom: top + 20, height: 20, left: 0, right: 300, width: 300 }),
      });
      listEl.append(span);
    };
    addLineDom("0-3000-Me", "Rotterdam roof budget", 500);
    addLineDom("6000-9000-Them", "Another Rotterdam note", 700);
    scrollerEl.append(listEl);
    container.append(scrollerEl);

    const makePart = (startMs: number, speaker: string, text: string): PartRow => ({
      id: `${startMs}-${startMs + 3000}-${speaker}`,
      cue: { startMs, endMs: startMs + 3000, speaker, text },
      part: { at: 0, lineMs: startMs, startMs, endMs: startMs + 3000, text, label: speaker },
      pieces: [...wordPieces(text, "en")],
    });

    let latestApi: ReturnType<typeof useTranscriptFind> | null = null;
    function Harness({ parts }: { parts: PartRow[] }) {
      const anchors = useLineAnchors({ current: listEl }, "words");
      latestApi = useTranscriptFind({
        owner: "live-find-test",
        container: { current: scrollerEl },
        list: { current: listEl },
        parts,
        anchors,
        onNavigate,
      });
      return null;
    }

    const initialParts = [
      makePart(0, "Me", "Rotterdam roof budget"),
      makePart(6000, "Them", "Another Rotterdam note"),
    ];
    await act(async () => {
      root?.render(createElement(Harness, { parts: initialParts }));
    });
    await act(async () => {
      latestApi?.openFind();
      latestApi?.barProps.onQueryChange("Rotterdam");
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // User scrolls elsewhere while reading; a new live line arrives.
    scrollerEl.scrollTop = 950;
    addLineDom("12000-15000-Me", "Third Rotterdam line arrives", 900);
    await act(async () => {
      root?.render(
        createElement(Harness, {
          parts: [...initialParts, makePart(12000, "Me", "Third Rotterdam line arrives")],
        }),
      );
    });
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(scrollerEl.scrollTop).toBe(950);

    // Explicitly stepping to the next match DOES scroll.
    await act(async () => {
      latestApi?.barProps.onStep(1);
    });
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  test("scrollTranscriptTo scrolls to an off-screen content-visibility turn whose inner rect starts at zero", async () => {
    const { scrollTranscriptTo } = await import("../../src/renderer/src/viewer/lineAnchors");
    const scrollerEl = document.createElement("div") as unknown as HTMLDivElement;
    const turnEl = document.createElement("li") as unknown as HTMLLIElement;
    const lineEl = document.createElement("span") as unknown as HTMLSpanElement;
    turnEl.dataset.turn = "t1";
    turnEl.append(lineEl);
    scrollerEl.append(turnEl);
    scrollerEl.scrollTop = 0;

    // Viewport is y=[100, 400] (height 300). Turn sits at y=2500 relative to viewport when scrollTop=0.
    Object.defineProperty(scrollerEl, "getBoundingClientRect", {
      value: () => ({ top: 100, bottom: 400, height: 300, left: 0, right: 400, width: 400 }),
    });
    Object.defineProperty(turnEl, "getBoundingClientRect", {
      value: () => ({
        top: 2500 - scrollerEl.scrollTop,
        bottom: 2580 - scrollerEl.scrollTop,
        height: 80,
        left: 0,
        right: 380,
        width: 380,
      }),
    });
    // Inner range rect is 0x0 while off-screen, then reports exact line rect (+260px inside a tall turn) once visible.
    const range = {
      getBoundingClientRect: () => {
        const turnTop = 2500 - scrollerEl.scrollTop;
        if (turnTop > 400 || turnTop + 320 < 100) {
          return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 } as DOMRect;
        }
        return {
          top: turnTop + 260,
          bottom: turnTop + 280,
          height: 20,
          left: 0,
          right: 300,
          width: 300,
        } as DOMRect;
      },
    };

    scrollTranscriptTo(scrollerEl, range, lineEl, true);
    // First pass brings turn (2500) to y=200 (scrollTop=2300); line sits at y=460 (> 352), so second pass places it at y=200 (scrollTop=2560).
    expect(scrollerEl.scrollTop).toBe(2560);
  });

  test("Citation highlight survives when an earlier row shifts a 50-row group boundary", async () => {
    Object.defineProperty(document, "createRange", {
      configurable: true,
      value: () => {
        let startNode: Text | null = null;
        let startOffset = 0;
        let endOffset = 0;
        return {
          setStartBefore() {},
          setEndAfter() {},
          setStart(node: Text, offset: number) {
            startNode = node;
            startOffset = offset;
          },
          setEnd(_node: Text, offset: number) {
            endOffset = offset;
          },
          surroundContents(wrapper: HTMLElement) {
            if (!startNode) return;
            const before = startNode.data.slice(0, startOffset);
            const mid = startNode.data.slice(startOffset, endOffset);
            const after = startNode.data.slice(endOffset);
            const parent = startNode.parentNode;
            if (!parent) return;
            if (before) parent.insertBefore(document.createTextNode(before), startNode);
            wrapper.textContent = mid;
            parent.insertBefore(wrapper, startNode);
            if (after) parent.insertBefore(document.createTextNode(after), startNode);
            parent.removeChild(startNode);
          },
        };
      },
    });
    const { TranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");

    // 55 turns -> group 0 has turns 1..50, group 1 starts at turn 51 (cited).
    servedVtt = makeVtt(55);
    const citedTarget: ViewerTarget = {
      documentId: "doc-600",
      request: 1,
      quote: "Turn number 51 discusses Rotterdam roof budget item 51.",
      transcriptCue: { startMs: 50 * 6_000, endMs: 50 * 6_000 + 4_000, part: true },
    };
    const savedMeeting = {
      ...liveMeeting(55),
      status: "stopped",
      stoppedAt: "2026-10-14T10:00:00.000Z",
      transcript: { ...liveMeeting(55).transcript, state: "saved" },
    } as unknown as Meeting;
    await act(async () => {
      useMeetings.setState({ meetings: [savedMeeting] });
      root?.render(
        createElement(TranscriptView, { document: transcriptDoc("v55"), target: citedTarget }),
      );
    });
    await flush();
    const marksBefore = container.querySelectorAll("[data-quote-highlight]").length;
    expect(marksBefore).toBeGreaterThan(0);

    // Prepend one cue before turn 51, shifting group 1's first turn from 51 to 50 and remounting group 1.
    const extraCue = "00:00:00.000 --> 00:00:01.000\n<v Them>Opening remark.\n\n";
    servedVtt = servedVtt.replace("WEBVTT\n\n", `WEBVTT\n\n${extraCue}`);
    await act(async () => {
      useMeetings.setState({
        meetings: [
          {
            ...savedMeeting,
            transcript: { ...savedMeeting.transcript, lines: 56 },
          } as unknown as Meeting,
        ],
      });
      root?.render(
        createElement(TranscriptView, { document: transcriptDoc("v56"), target: citedTarget }),
      );
    });
    await flush();
    expect(container.querySelectorAll("[data-quote-highlight]").length).toBe(marksBefore);
  });

  test("useMicPausedVisible rebinds IntersectionObserver when MicrophonePausedRow moves to another group", async () => {
    const observed: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe(el: Element) {
          observed.push(el);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { MeetingTranscriptView } = await import("../../src/renderer/src/viewer/TranscriptView");
    const { useMeetings } = await import("../../src/renderer/src/meetings");

    // 49 turns before microphonePausedAtMs -> paused row is index 49 (last row of group 0).
    servedVtt = makeVtt(49);
    const pausedAt = 49 * 6_000 + 5_000;
    const pausedMeeting = {
      ...liveMeeting(49),
      microphonePausedAtMs: pausedAt,
    } as unknown as Meeting;
    const onVisible = vi.fn();
    await act(async () => {
      useMeetings.setState({ meetings: [pausedMeeting] });
      root?.render(
        createElement(MeetingTranscriptView, {
          meeting: pausedMeeting,
          document: transcriptDoc("v49"),
          target: TARGET,
          bare: true,
          onMicPausedVisible: onVisible,
        }),
      );
    });
    await flush();
    const firstRow = container.querySelector('[data-testid="transcript-mic-paused"]');
    expect(firstRow).not.toBeNull();
    expect(observed.at(-1)).toBe(firstRow);

    // One late pre-pause turn arrives (50 turns before pausedAt) -> paused row moves to group 1 (new DOM node).
    servedVtt = makeVtt(50);
    const nextMeeting = {
      ...liveMeeting(50),
      microphonePausedAtMs: pausedAt,
    } as unknown as Meeting;
    await act(async () => {
      useMeetings.setState({ meetings: [nextMeeting] });
      root?.render(
        createElement(MeetingTranscriptView, {
          meeting: nextMeeting,
          document: transcriptDoc("v50"),
          target: TARGET,
          bare: true,
          onMicPausedVisible: onVisible,
        }),
      );
    });
    await flush();
    const movedRow = container.querySelector('[data-testid="transcript-mic-paused"]');
    expect(movedRow).not.toBeNull();
    expect(movedRow).not.toBe(firstRow);
    expect(observed.at(-1)).toBe(movedRow);
  });
});
