import type { Editor } from "@tiptap/core";
import { act, createElement, Fragment } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import { markSentence } from "../../src/core/answers/checks/sentences";
import {
  type AgentPairing,
  BLOCK_ID_ATTRIBUTE,
  type CheckDoc,
  type CheckItem,
  type CheckItemStart,
  type ClaimCheckAttributes,
  type Document,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
  type TabItem,
  type WindowLayout,
} from "../../src/core/api";
import type { Language } from "../../src/core/language";
import { writeMindCheck } from "../../src/shared/mindCheck";
import { writeVerification } from "../../src/shared/verification";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

type Verdict = "contradicted" | "supported" | "unchecked";

const SENTENCES = [
  "The 07:40 crossing carried 412 passengers in Q3 2026.",
  "Weekday freight vans share the sole ramp.",
  "Dredging took 42% of annual capital spend.",
  "Ramp maintenance cost 280,000 in 2025.",
  "Pilotage operations cost 620,000 in 2025.",
  "Total harbour spend was 2,100,000 in 2025.",
];

const CLAUDE_PAIRING: AgentPairing = {
  id: "pairing-claude",
  name: "Claude Code",
  folderIds: ["__all__"],
  client: "claude-code",
  propose: false,
  lastUsedAt: "2026-12-13T10:00:00.000Z",
  createdAt: "2026-12-13T10:00:00.000Z",
};

function makeCheckDoc(
  documentId: string,
  contentHash: string,
  targetId: string,
  verdicts: readonly Verdict[],
  wholeRun: boolean,
): CheckDoc {
  const doc = new Y.Doc();
  try {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pages: Record<string, number> = {};
    SENTENCES.forEach((sentence, index) => {
      const blockId = `p-${index + 1}`;
      pages[blockId] = 1;
      const paragraph = createYElement({
        type: "paragraph",
        attrs: { [BLOCK_ID_ATTRIBUTE]: blockId },
        content: [{ type: "text", text: sentence }],
      });
      blocks.insert(blocks.length, [paragraph]);
      const verdict = verdicts[index] ?? "unchecked";
      if (verdict !== "unchecked") {
        const check: ClaimCheckAttributes = {
          id: `chk-${index + 1}`,
          request: "req-1",
          action: "find-support",
          state: verdict,
          reason: null,
          detail: null,
          providerId: null,
          modelId: null,
          agent: "Claude Code",
          text: sentence,
          evidence:
            verdict === "supported"
              ? {
                  documentId: "source-doc",
                  documentName: "Report.pdf",
                  passageId: "p-1",
                  quote: sentence,
                  location: null,
                  pageFrom: 1,
                  pageTo: 1,
                  contentHash: "src-hash",
                  check: "found",
                  checkReason: null,
                }
              : null,
          says: verdict === "contradicted" ? "Report.pdf gives another figure." : null,
          unsupported: null,
          calculation: null,
          citedCaseUnchecked: false,
          citedCaseFound: false,
          scope: { folderId: null, widened: false },
          versions: [],
          excluded: [],
          checkedAt: "2026-12-13T10:05:00.000Z",
          outside: true,
        };
        markSentence(paragraph, 0, sentence.length, check);
      }
    });
    const settings = doc.getMap(MIND_SETTINGS_FIELD);
    writeVerification(settings, {
      documentId,
      documentName: "Ferry-Study.docx",
      pages,
      claims: null,
      comments: false,
    });
    if (wholeRun) {
      writeMindCheck(settings, {
        at: "2026-12-13T10:05:00.000Z",
        sentences: SENTENCES.length,
        stop: null,
        skipped: [],
        unexamined: [],
      });
    }
    return {
      targetId,
      of: { kind: "file", documentId, contentHash },
      state: Y.encodeStateAsUpdate(doc),
    };
  } finally {
    doc.destroy();
  }
}

function referenceListDoc(documentId: string, contentHash: string, targetId: string): CheckDoc {
  const doc = new Y.Doc();
  try {
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const lines = [
      { type: "heading", text: "References" },
      { type: "paragraph", text: "Smith, J. (2019). Harbour tides. Journal of Ports, 4, 1-9." },
      { type: "paragraph", text: "Lee, M. (2021). Ferry crossings. Harbour Press." },
    ];
    const pages: Record<string, number> = {};
    lines.forEach(({ type, text }, index) => {
      const blockId = `r-${index + 1}`;
      pages[blockId] = 1;
      const attrs = { [BLOCK_ID_ATTRIBUTE]: blockId, ...(type === "heading" && { level: 1 }) };
      blocks.insert(blocks.length, [
        createYElement({ type, attrs, content: [{ type: "text", text }] }),
      ]);
    });
    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId,
      documentName: "Ferry-Study.docx",
      pages,
      claims: null,
      comments: false,
    });
    return {
      targetId,
      of: { kind: "file", documentId, contentHash },
      state: Y.encodeStateAsUpdate(doc),
    };
  } finally {
    doc.destroy();
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const docxDocument = (id: string, contentHash: string): Document =>
  ({
    id,
    name: "Ferry-Study.docx",
    title: "Ferry Study",
    path: "/tmp/Ferry-Study.docx",
    kind: "docx",
    status: "ready",
    fileStatus: "available",
    contentHash,
    failure: null,
    speakers: null,
    tags: [],
    createdAt: "2026-12-13T10:00:00.000Z",
    updatedAt: "2026-12-13T10:00:00.000Z",
  }) as unknown as Document;

async function flushMicrotasks(turns = 10) {
  await act(async () => {
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
  });
}

describe("file check counts at start and end (#4374)", () => {
  let mounted: ReturnType<typeof mountViewerDom> | null = null;
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let readCheckDocImpl: (item: CheckItem) => Promise<CheckDoc | null> = async () => null;
  let checkItemImpl: (input: { item: CheckItem }) => Promise<CheckItemStart> = async () => ({
    kind: "refused",
    made: { ok: false, reason: "no-text" },
  });

  const emit = (event: string, payload: unknown) => {
    act(() => {
      for (const handler of [...(listeners.get(event) ?? [])]) handler(payload);
    });
  };

  let openMenu: Element | null = null;
  beforeEach(() => {
    vi.useFakeTimers();
    readCheckDocImpl = async () => null;
    mounted = mountViewerDom(() => ({ status: 200, bytes: new Uint8Array() }), {
      on: (event: string, handler: (payload: unknown) => void) => {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(handler);
        return () => {
          set?.delete(handler);
        };
      },
      readCheckDoc: (item: CheckItem) => readCheckDocImpl(item),
      checkItem: (input: { item: CheckItem }) => checkItemImpl(input),
      stopItemCheck: async () => undefined,
      listAgentPairings: async () => [CLAUDE_PAIRING],
      listItemCheckers: async () => [],
    });
    vi.stubGlobal("navigator", {
      platform: "Linux",
      languages: ["en"],
      userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
    });
    vi.stubGlobal("getComputedStyle", () => ({
      fontStyle: "normal",
      fontWeight: "400",
      fontSize: "14px",
      fontFamily: "sans-serif",
      getPropertyValue: () => "",
    }));
    Object.defineProperty(document, "getSelection", { value: () => null, configurable: true });
    // The test DOM doesn't know `:popover-open`.
    const query = document.querySelector.bind(document);
    vi.spyOn(document, "querySelector").mockImplementation((selector: string) =>
      selector.includes(":popover-open") ? openMenu : query(selector),
    );
    openMenu = null;
    vi.stubGlobal("HTMLInputElement", document.createElement("input").constructor);
    vi.stubGlobal("HTMLTextAreaElement", document.createElement("textarea").constructor);
    Object.assign(window, {
      getSelection: () => null,
      reportError: () => undefined,
      matchMedia: () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    const proto = (window as unknown as { HTMLElement: { prototype: Record<string, unknown> } })
      .HTMLElement.prototype;
    proto.showPopover = () => undefined;
    proto.hidePopover = () => undefined;
    const origMatches = proto.matches as ((selector: string) => boolean) | undefined;
    proto.matches = function matches(this: Element, selector: string) {
      if (selector === ":popover-open") return false;
      return origMatches ? origMatches.call(this, selector) : false;
    };
  });

  afterEach(async () => {
    const { useItemChecks } = await import("../../src/renderer/src/itemCheck");
    const { useAgentAsked } = await import("../../src/renderer/src/askedAgent");
    if (mounted) {
      await act(() => mounted?.root.render(null));
      await mounted.unmount();
      mounted = null;
    }
    useItemChecks.setState({ running: {}, outcomes: {}, outcomeHashes: {} });
    useAgentAsked.setState({ byKey: {} });
    vi.useRealTimers();
  });

  /** A window whose front tab shows this. */
  const layoutShowing = (item: TabItem) =>
    ({
      focusedGroupId: "group",
      groups: [{ id: "group", activeTabId: "tab", tabs: [{ id: "tab", item }] }],
    }) as unknown as WindowLayout;

  async function mountButton(language: Language, doc: Document) {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    const { installAskedAgent } = await import("../../src/renderer/src/askedAgent");
    const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
    installAskedAgent();
    await act(() => {
      useConversations.setState({ list: [], openId: null } as never);
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [doc],
        library: null,
        keptCitationTexts: [],
        settings: { language, device: {} } as never,
        layout: layoutShowing({ kind: "document", documentId: doc.id }),
      });
    });
    const history: { state: string; words: string }[] = [];
    const record = () => {
      const btn = mounted?.container.querySelector('[data-testid="note-check"]');
      if (!btn) return;
      const state = btn.getAttribute("data-state") ?? "";
      const words = (btn.querySelector(".note-check-words")?.textContent ?? btn.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const last = history.at(-1);
      if (!last || last.state !== state || last.words !== words) history.push({ state, words });
    };
    const observer = new MutationObserver(record);
    if (mounted) {
      observer.observe(mounted.container, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    }
    await act(() =>
      mounted?.root.render(createElement(FileCheckButton, { document: doc, contentHash: null })),
    );
    await flushMicrotasks();
    record();
    return {
      history,
      button: () =>
        mounted?.container.querySelector<HTMLButtonElement>('[data-testid="note-check"]'),
      card: () => mounted?.container.querySelector<HTMLElement>('[data-testid="file-check-card"]'),
      stop: () => observer.disconnect(),
    };
  }

  // protects=Try again asks what the press that failed asked, not everything (#5027); fails_when=it asks every sentence after Check again on the added file's line, or after a plain press
  test.each([
    { pressed: { added: true }, tries: { added: true }, verdicts: 6 },
    { pressed: {}, tries: {}, verdicts: 6 },
    { pressed: { again: true }, tries: { again: true }, verdicts: 6 },
    { pressed: { again: true }, tries: {}, verdicts: 4 },
  ])("Try again after $pressed with $verdicts of 6 judged asks $tries", async (each) => {
    const doc = docxDocument("doc-again", "hash-again");
    const targetId = "file:again";
    const verdicts = Array.from({ length: each.verdicts }, () => "supported" as const);
    readCheckDocImpl = async () =>
      makeCheckDoc(doc.id, doc.contentHash, targetId, verdicts, each.verdicts === 6);
    const asked: { again?: boolean; added?: boolean }[] = [];
    checkItemImpl = async ({ item: _item, ...more }) => {
      asked.push(more);
      const error = { kind: "other", message: "Broke." } as never;
      return { kind: "app", targetId, result: { kind: "failed", error } };
    };
    const ui = await mountButton("en", doc);
    const { pressCheck } = await import("../../src/renderer/src/itemCheck");
    await act(async () => {
      await pressCheck({ kind: "file", documentId: doc.id }, undefined, undefined, each.pressed);
    });
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    const again = document.querySelector<HTMLButtonElement>('[data-testid="file-check-try-again"]');
    expect(again).not.toBeNull();
    await act(() => again?.click());
    await flushMicrotasks();
    expect(asked).toEqual([each.pressed, each.tries]);
  });

  for (const language of ["en", "zh-CN"] as const) {
    // protects=first own-AI file Check never flashes Check after press and shows final counts at once when reports arrive faster than READ_AGAIN_MS (#4374); fails_when=button flashes check state or opens card with mid-run/unchecked counts
    test(`first own-AI file Check shows final counts at once without Check flash (${language})`, async () => {
      const doc = docxDocument(`doc-first-${language}`, `hash-first-${language}`);
      const targetId = `file:first-${language}`;
      const finalDoc = makeCheckDoc(
        doc.id,
        doc.contentHash,
        targetId,
        ["contradicted", "contradicted", "contradicted", "contradicted", "supported", "supported"],
        true,
      );
      let currentDoc: CheckDoc | null = null;
      let holdFinalRead: ReturnType<typeof deferred<CheckDoc | null>> | null = null;
      readCheckDocImpl = () =>
        holdFinalRead ? holdFinalRead.promise : Promise.resolve(currentDoc);
      const checkStart = deferred<CheckItemStart>();
      checkItemImpl = () => checkStart.promise;

      const ui = await mountButton(language, doc);
      expect(ui.button()?.getAttribute("data-state")).toBe("check");
      ui.history.length = 0;

      // Press Check: immediately enters checking.
      await act(() => {
        ui.button()?.click();
      });
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");

      // core.checkItem resolves with own-ai started while file CheckDoc is still null.
      checkStart.resolve({
        kind: "own-ai",
        targetId,
        start: { kind: "started", pairing: CLAUDE_PAIRING },
      });
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");

      // Reports arrive every 25ms (< 150ms debounce), starving debounced reads.
      currentDoc = makeCheckDoc(doc.id, doc.contentHash, targetId, ["contradicted"], false);
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
      emit("agents.ownCheckProgress", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        done: 1,
        total: 6,
      });
      await act(async () => {
        vi.advanceTimersByTime(25);
      });

      currentDoc = makeCheckDoc(
        doc.id,
        doc.contentHash,
        targetId,
        ["contradicted", "contradicted"],
        false,
      );
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
      emit("agents.ownCheckProgress", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        done: 2,
        total: 6,
      });
      await act(async () => {
        vi.advanceTimersByTime(25);
      });

      // Final report lands and agents.ownCheck fires immediately while the 150ms debounce is pending.
      currentDoc = finalDoc;
      holdFinalRead = deferred<CheckDoc | null>();
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
      emit("agents.ownCheck", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();

      // Still checking while the final read is in flight: never shows stale mid-run counts.
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");
      expect(ui.card()).toBeNull();

      // Final read lands: button and auto-opened card show final counts at once (0ms debounce wait).
      holdFinalRead.resolve(finalDoc);
      await flushMicrotasks();

      const expectedButton = language === "zh-CN" ? "需要留意 4 处" : "4 need a look";
      expect(ui.button()?.getAttribute("data-state")).toBe("look");
      expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe(
        expectedButton,
      );
      expect(ui.card()).not.toBeNull();
      expect(
        ui.card()?.querySelector('[data-testid="file-health-look"]')?.getAttribute("data-count"),
      ).toBe("4");
      // A file has no Citations to add, so what backs a sentence is supported, plainly (#4956).
      expect(
        ui
          .card()
          ?.querySelector('[data-testid="file-health-supported"]')
          ?.getAttribute("data-count"),
      ).toBe("2");
      expect(ui.card()?.querySelector('[data-testid="file-health-notYetCited"]')).toBeNull();
      expect(ui.card()?.querySelector('[data-testid="file-health-toCheck"]')).toBeNull();

      // Never flashed back to "check" or any mid-run count after pressing Check.
      expect(ui.history.some((each) => each.state === "check")).toBe(false);
      expect(ui.history.filter((each) => each.state === "look").map((each) => each.words)).toEqual([
        expectedButton,
      ]);
      ui.stop();
    });

    // protects=repeat own-AI file Check shows final counts at once when rapid bursts starve READ_AGAIN_MS and discards stale out-of-order reads (#4374); fails_when=old or mid-run counts appear when checking ends
    test(`repeat own-AI file Check shows final counts at once and ignores late stale reads (${language})`, async () => {
      const doc = docxDocument(`doc-repeat-${language}`, `hash-repeat-${language}`);
      const targetId = `file:repeat-${language}`;
      const priorDoc = makeCheckDoc(
        doc.id,
        doc.contentHash,
        targetId,
        ["contradicted", "contradicted", "supported", "supported", "supported", "supported"],
        true,
      );
      const midDoc = makeCheckDoc(
        doc.id,
        doc.contentHash,
        targetId,
        ["contradicted", "contradicted", "contradicted"],
        false,
      );
      const finalDoc = makeCheckDoc(
        doc.id,
        doc.contentHash,
        targetId,
        [
          "contradicted",
          "contradicted",
          "contradicted",
          "contradicted",
          "contradicted",
          "supported",
        ],
        true,
      );
      let readCount = 0;
      const staleRead = deferred<CheckDoc | null>();
      const finalRead = deferred<CheckDoc | null>();
      readCheckDocImpl = () => {
        readCount += 1;
        if (readCount === 1) return Promise.resolve(priorDoc);
        if (readCount === 2) return staleRead.promise;
        return finalRead.promise;
      };
      checkItemImpl = async () => ({
        kind: "own-ai",
        targetId,
        start: { kind: "started", pairing: CLAUDE_PAIRING },
      });

      const ui = await mountButton(language, doc);
      const priorWords = language === "zh-CN" ? "需要留意 2 处" : "2 need a look";
      expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe(priorWords);

      // Open card and press Check again.
      await act(() => {
        ui.button()?.click();
      });
      await flushMicrotasks();
      ui.history.length = 0;
      await act(() => {
        ui.card()?.querySelector<HTMLButtonElement>('[data-testid="file-check-again"]')?.click();
      });
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");

      // One debounced mid-run read starts (readCount = 2) and stays slow while faster reports arrive.
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(readCount).toBe(2);

      // Faster reports (< 150ms) and immediate end.
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
      await act(async () => {
        vi.advanceTimersByTime(30);
      });
      emit("agents.ownCheck", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();
      expect(readCount).toBe(3);
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");

      // Final read resolves first, then the earlier slow mid-run read resolves late.
      finalRead.resolve(finalDoc);
      await flushMicrotasks();
      staleRead.resolve(midDoc);
      await flushMicrotasks();

      const expectedFinal = language === "zh-CN" ? "需要留意 5 处" : "5 need a look";
      expect(ui.button()?.getAttribute("data-state")).toBe("look");
      expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe(
        expectedFinal,
      );
      expect(
        ui.card()?.querySelector('[data-testid="file-health-look"]')?.getAttribute("data-count"),
      ).toBe("5");
      const supportedCount =
        Number(
          ui
            .card()
            ?.querySelector('[data-testid="file-health-supported"]')
            ?.getAttribute("data-count") ?? "0",
        ) +
        Number(
          ui
            .card()
            ?.querySelector('[data-testid="file-health-notYetCited"]')
            ?.getAttribute("data-count") ?? "0",
        );
      expect(supportedCount).toBe(1);
      expect(ui.card()?.querySelector('[data-testid="file-health-toCheck"]')).toBeNull();

      // Never showed prior or mid-run counts after checking began.
      expect(ui.history.filter((each) => each.state === "look").map((each) => each.words)).toEqual([
        expectedFinal,
      ]);
      ui.stop();
    });
  }

  // protects=built-in app file Check waits for the final check-doc read before clearing running or opening the card (#4374); fails_when=Check flashes or stale counts show before the 150ms debounce
  test("first built-in app file Check reads final counts before clearing running", async () => {
    const doc = docxDocument("doc-app", "hash-app");
    const targetId = "file:app-1";
    const finalDoc = makeCheckDoc(
      doc.id,
      doc.contentHash,
      targetId,
      ["contradicted", "contradicted", "contradicted", "contradicted", "supported", "supported"],
      true,
    );
    let readCall = 0;
    const forcedRead = deferred<CheckDoc | null>();
    readCheckDocImpl = () => {
      readCall += 1;
      return readCall === 1 ? Promise.resolve(null) : forcedRead.promise;
    };
    const appRun = deferred<CheckItemStart>();
    checkItemImpl = () => appRun.promise;

    const ui = await mountButton("en", doc);
    ui.history.length = 0;
    await act(() => {
      ui.button()?.click();
    });
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    // Fast change bursts during the built-in run, then checkItem completes immediately.
    emit("checkDoc.changed", {
      targetId,
      of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
    });
    await act(async () => {
      vi.advanceTimersByTime(30);
    });
    appRun.resolve({
      kind: "app",
      targetId,
      result: { kind: "checked", claims: 6, checked: 6, stop: null },
    });
    await flushMicrotasks();

    // Still checking while forced final read is in flight.
    expect(readCall).toBe(2);
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    forcedRead.resolve(finalDoc);
    await flushMicrotasks();

    expect(ui.button()?.getAttribute("data-state")).toBe("look");
    expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe(
      "4 need a look",
    );
    expect(
      ui.card()?.querySelector('[data-testid="file-health-look"]')?.getAttribute("data-count"),
    ).toBe("4");
    expect(ui.card()?.querySelector('[data-testid="file-health-toCheck"]')).toBeNull();
    expect(ui.history.some((each) => each.state === "check")).toBe(false);
    ui.stop();
  });

  test("a built-in Check with a hung final read offers another try", async () => {
    const { FINAL_READ_TIMEOUT_MS } = await import("../../src/renderer/src/fileCheckStore");
    const doc = docxDocument("doc-app-hung", "hash-app-hung");
    const targetId = "file:app-hung";
    const mid = makeCheckDoc(doc.id, doc.contentHash, targetId, ["contradicted"], false);
    const retry = deferred<CheckDoc | null>();
    let reads = 0;
    let runs = 0;
    readCheckDocImpl = () => {
      reads += 1;
      if (reads === 1) return Promise.resolve(mid);
      if (reads === 2) return new Promise<CheckDoc | null>(() => undefined);
      if (reads === 3) return new Promise<CheckDoc | null>(() => undefined);
      return retry.promise;
    };
    checkItemImpl = async () => {
      runs += 1;
      return {
        kind: "app",
        targetId,
        result: { kind: "checked", claims: 1, checked: 1, stop: null },
      };
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const ui = await mountButton("zh-CN", doc);
      await act(() => ui.button()?.click());
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");
      await act(async () => vi.advanceTimersByTime(FINAL_READ_TIMEOUT_MS));
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("title")).toContain("无法读取核对结果");
      expect(ui.button()?.textContent).toContain("核对失败");
      expect(ui.card()?.querySelector('[data-testid="file-check-problem"]')?.textContent).toContain(
        "无法读取核对结果",
      );
      expect(ui.card()?.querySelector('[data-testid="file-health-look"]')).toBeNull();
      await act(() =>
        ui
          .card()
          ?.querySelector<HTMLButtonElement>('[data-testid="file-check-try-again"]')
          ?.click(),
      );
      await flushMicrotasks();
      expect(runs).toBe(1);
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");
      expect(ui.card()?.querySelector('[data-testid="file-health-look"]')).toBeNull();
      await act(async () => vi.advanceTimersByTime(FINAL_READ_TIMEOUT_MS));
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("failed");
      expect(ui.button()?.getAttribute("title")).toContain("无法读取核对结果");
      await act(() =>
        ui
          .card()
          ?.querySelector<HTMLButtonElement>('[data-testid="file-check-try-again"]')
          ?.click(),
      );
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");
      expect(ui.card()?.querySelector('[data-testid="file-health-look"]')).toBeNull();
      await act(() => retry.resolve(null));
      await flushMicrotasks();
      expect(runs).toBe(1);
      expect(ui.card()?.querySelector('[data-testid="file-check-problem"]')).toBeNull();
      expect(ui.button()?.getAttribute("data-state")).toBe("check");
      ui.stop();
    } finally {
      errorSpy.mockRestore();
    }
  });

  const ADD_DOCUMENTS = { en: "Add Documents…", "zh-CN": "添加文档…" } as const;
  const NOTHING_TO_CHECK_AGAINST = {
    all: {
      en: "Nothing to check against: add Documents first.",
      "zh-CN": "没有可核对的文档：请先添加文档。",
    },
    folder: {
      en: "Nothing to check against: add Documents to this Folder.",
      "zh-CN": "没有可核对的文档：请在这个文件夹中添加文档。",
    },
  } as const;
  const nothingAnswers = [
    {
      by: "app",
      words: "all",
      folderId: null,
      result: { kind: "no-documents", folderId: null },
    },
    {
      by: "own-ai",
      words: "all",
      folderId: null,
      problem: "no-documents",
    },
    {
      by: "app, a Folder with no Document",
      words: "folder",
      folderId: "folder-bay",
      result: { kind: "no-documents", folderId: "folder-bay" },
    },
    {
      by: "app, a Folder holding only cited Documents",
      words: "folder",
      folderId: "folder-bay",
      result: { kind: "only-cited", folderId: "folder-bay" },
    },
  ] as const;
  for (const answer of nothingAnswers) {
    for (const language of ["en", "zh-CN"] as const) {
      // protects=#4244: a file with no Document to check it against offers Add Documents, the app's own picker, adding into the Folder the check searched when it names one, not a Try again that can only fail again, on the built-in check and the User's own AI alike; the pill stays Check for the next press; fails_when=the card offers Try again, Add Documents opens nothing or adds outside that Folder, or the card stays on its old answer
      test(`a file with nothing to check it against offers Add Documents (${answer.by}, ${language})`, async () => {
        const doc = docxDocument(`doc-none-${language}`, `hash-none-${language}`);
        const targetId = `file:none-${language}`;
        let presses = 0;
        readCheckDocImpl = () => Promise.resolve(null);
        checkItemImpl = async () => {
          presses += 1;
          return "result" in answer
            ? { kind: "app", targetId, result: answer.result }
            : {
                kind: "own-ai",
                targetId,
                start: { kind: "problem", pairing: CLAUDE_PAIRING, problem: answer.problem },
              };
        };
        const { useAppStore } = await import("../../src/renderer/src/store");
        const pickDocuments = vi.fn(async () => undefined);
        const pickDocumentsIntoFolder = vi.fn(async (_folderId: string) => undefined);
        const original = useAppStore.getState();
        useAppStore.setState({ pickDocuments, pickDocumentsIntoFolder });
        try {
          const ui = await mountButton(language, doc);
          await act(() => ui.button()?.click());
          await flushMicrotasks();
          const problem = ui.card()?.querySelector('[data-testid="file-check-problem"]');
          expect(problem?.textContent).toContain(NOTHING_TO_CHECK_AGAINST[answer.words][language]);
          expect(ui.card()?.querySelector('[data-testid="file-check-try-again"]')).toBeNull();
          const adding = ui
            .card()
            ?.querySelector<HTMLButtonElement>('[data-testid="file-check-add-documents"]');
          expect(adding?.textContent).toBe(ADD_DOCUMENTS[language]);
          expect(ui.button()?.getAttribute("data-state")).toBe("check");
          await act(() => adding?.click());
          await flushMicrotasks();
          if (answer.folderId) {
            expect(pickDocumentsIntoFolder.mock.calls).toEqual([[answer.folderId]]);
            expect(pickDocuments).not.toHaveBeenCalled();
          } else {
            expect(pickDocuments).toHaveBeenCalledTimes(1);
            expect(pickDocumentsIntoFolder).not.toHaveBeenCalled();
          }
          expect(ui.card()).toBeNull();
          expect(ui.button()?.getAttribute("data-state")).toBe("check");
          await act(() => ui.button()?.click());
          await flushMicrotasks();
          expect(presses).toBe(2);
          ui.stop();
        } finally {
          useAppStore.setState({
            pickDocuments: original.pickDocuments,
            pickDocumentsIntoFolder: original.pickDocumentsIntoFolder,
          });
        }
      });
    }
  }

  // protects=#4244: while the pill reads Check because nothing has run, a press runs the check again, with the refusal's card open or closed, so a refusal whose reason has gone never sticks; fails_when=the press only closes or reopens the old card
  test("a press on the Check pill after a refusal runs the check again", async () => {
    const doc = docxDocument("doc-again", "hash-again");
    let presses = 0;
    readCheckDocImpl = () => Promise.resolve(null);
    checkItemImpl = async () => {
      presses += 1;
      return {
        kind: "own-ai",
        targetId: "file:again",
        start: { kind: "problem", pairing: CLAUDE_PAIRING, problem: "unreachable" },
      };
    };
    const ui = await mountButton("en", doc);
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(ui.card()).not.toBeNull();
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(presses).toBe(2);
    expect(ui.card()?.textContent).toContain("Claude Code can’t be reached right now.");
    const close = [...(ui.card()?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Close",
    );
    await act(() => close?.click());
    expect(ui.card()).toBeNull();
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(presses).toBe(3);
    expect(ui.card()).not.toBeNull();
    ui.stop();
  });

  // protects=#4244: a file with no sentence to check opens its card on the next press, with its reference list, instead of running the check again; fails_when=every press runs the check and the card never opens
  test("a press after a check found no sentences opens the card", async () => {
    const doc = docxDocument("doc-none", "hash-none");
    let presses = 0;
    const listed = referenceListDoc(doc.id, doc.contentHash, "file:none");
    readCheckDocImpl = () => Promise.resolve(listed);
    checkItemImpl = async () => {
      presses += 1;
      return { kind: "app", targetId: "file:none", result: { kind: "nothing" } };
    };
    const ui = await mountButton("en", doc);
    await flushMicrotasks();
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(ui.card()).toBeNull();
    expect(ui.button()?.getAttribute("data-state")).toBe("check");
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(presses).toBe(1);
    expect(ui.card()?.textContent).toContain("This file has no sentences to check.");
    ui.stop();
  });

  // protects=#4244: Home's press opens the refusal only while it stands: a refusal dismissed before the file is shown opens no card; fails_when=a bare card opens by itself the next time the file is shown
  test("a Check pressed from elsewhere opens no card once its refusal is dismissed", async () => {
    const { pressCheckFrom } = await import("../../src/renderer/src/itemCard");
    const { dismissItemOutcome } = await import("../../src/renderer/src/itemCheck");
    const doc = docxDocument("doc-gone", "hash-gone");
    readCheckDocImpl = () => Promise.resolve(null);
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId: "file:gone",
      start: { kind: "problem", pairing: CLAUDE_PAIRING, problem: "no-documents" },
    });
    const item = { kind: "file", documentId: doc.id } as const;
    await act(() => pressCheckFrom(item));
    dismissItemOutcome(item);
    const ui = await mountButton("en", doc);
    await flushMicrotasks();
    expect(ui.card()).toBeNull();
    ui.stop();
  });

  // protects=#4244: a Check pressed from Home is never answered with nothing: its refusal opens in the file's card, under its Check pill, with the same way on; a press that started a run opens nothing; fails_when=Home's press leaves the pill at Check and the card shut
  test("a Check pressed from elsewhere opens its refusal in the file's card", async () => {
    const { pressCheckFrom } = await import("../../src/renderer/src/itemCard");
    const doc = docxDocument("doc-home", "hash-home");
    readCheckDocImpl = () => Promise.resolve(null);
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId: "file:home",
      start: { kind: "problem", pairing: CLAUDE_PAIRING, problem: "no-documents" },
    });
    const ui = await mountButton("zh-CN", doc);
    await act(() => pressCheckFrom({ kind: "file", documentId: doc.id }));
    await flushMicrotasks();
    expect(ui.card()?.textContent).toContain("没有可核对的文档：请先添加文档。");
    expect(ui.card()?.querySelector('[data-testid="file-check-add-documents"]')).not.toBeNull();
    expect(ui.button()?.getAttribute("data-state")).toBe("check");
    ui.stop();
  });

  for (const { meanwhile, opens } of [
    { meanwhile: "watching it", opens: true },
    { meanwhile: "in another tab", opens: false },
    { meanwhile: "typing", opens: false },
    { meanwhile: "with a sentence's card open", opens: false },
    { meanwhile: "reading an earlier version", opens: false },
  ] as const) {
    // protects=#4956: a check started from the added line or the empty page ends with the file's card open, as its own button's does, but not over what the User does meanwhile, nor later when they come back; fails_when=the card stays shut for a User who waited, or opens over another tab, a text being typed, a sentence's card or an earlier version
    test(`a check pressed from elsewhere ends with its card ${opens ? "open" : "shut"} for a User ${meanwhile}`, async () => {
      const { pressCheckFrom } = await import("../../src/renderer/src/itemCard");
      const { useAppStore } = await import("../../src/renderer/src/store");
      const { useVersionView } = await import(
        "../../src/renderer/src/components/versions/useVersions"
      );
      const doc = docxDocument("doc-end", "hash-end");
      const targetId = "file:end";
      const done = makeCheckDoc(doc.id, doc.contentHash, targetId, ["contradicted"], true);
      readCheckDocImpl = () => Promise.resolve(done);
      checkItemImpl = async () => ({
        kind: "own-ai",
        targetId,
        start: { kind: "started", pairing: CLAUDE_PAIRING },
      });
      const ui = await mountButton("en", doc);
      await act(() => pressCheckFrom({ kind: "file", documentId: doc.id }));
      expect(ui.card()).toBeNull();
      const field = document.createElement("textarea");
      document.body.append(field);
      if (meanwhile === "typing") {
        Object.defineProperty(document, "activeElement", { value: field, configurable: true });
      }
      if (meanwhile === "with a sentence's card open") openMenu = field;
      if (meanwhile === "in another tab") {
        useAppStore.setState({ layout: layoutShowing({ kind: "mind", mindId: "other" }) });
      }
      if (meanwhile === "reading an earlier version") {
        useVersionView.setState({ byTab: { tab: {} as never } });
      }
      emit("agents.ownCheck", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();
      if (opens) expect(ui.card()).not.toBeNull();
      else expect(ui.card()).toBeNull();
      field.remove();
      openMenu = null;
      useVersionView.setState({ byTab: {} });
      Object.defineProperty(document, "activeElement", { value: null, configurable: true });
      ui.stop();
      if (!opens) {
        const again = await mountButton("en", doc);
        expect(again.card()).toBeNull();
        again.stop();
      }
    });
  }

  // protects=#4956: a check stopped before the User's AI started it opens no card when a later one, not started from here, ends; fails_when=the stopped press still waits for an end and opens the card over the User
  test("a check stopped before it started opens no card when another ends", async () => {
    const { pressCheckFrom } = await import("../../src/renderer/src/itemCard");
    const doc = docxDocument("doc-stopped", "hash-stopped");
    const targetId = "file:stopped";
    readCheckDocImpl = () =>
      Promise.resolve(makeCheckDoc(doc.id, doc.contentHash, targetId, ["supported"], true));
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId,
      start: { kind: "stopped", pairing: CLAUDE_PAIRING },
    });
    const ui = await mountButton("en", doc);
    await act(() => pressCheckFrom({ kind: "file", documentId: doc.id }));
    emit("agents.ownCheck", {
      mindId: targetId,
      pairingId: CLAUDE_PAIRING.id,
      outcome: "landed",
      problem: null,
    });
    await flushMicrotasks();
    expect(ui.card()).toBeNull();
    ui.stop();
  });

  // protects=#4956: the empty page's offer ends when its file is removed, and restoring the file later doesn't bring it back; fails_when=a file restored from Recently deleted is offered for a check as if just added
  test("a removed file is no longer offered on the empty page", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useJustAdded } = await import("../../src/renderer/src/justAdded");
    const draft = docxDocument("doc-draft", "hash-draft");
    const other = docxDocument("doc-other", "hash-other");
    useAppStore.setState({ documents: [draft, other] });
    const both = new Set([draft.id, other.id]);
    useJustAdded.setState({ ids: both, last: both });
    useAppStore.setState({ documents: [other] });
    useAppStore.setState({ documents: [other, draft] });
    expect([...useJustAdded.getState().ids]).toEqual([other.id]);
    expect([...useJustAdded.getState().last]).toEqual([other.id]);
    useJustAdded.setState({ ids: new Set(), last: new Set() });
  });

  // protects=#4244: a file in no Folder has no Folder to add into, so its card keeps Try again; fails_when=the card offers an Add Documents that adds nowhere useful
  test("a file in no Folder keeps Try again", async () => {
    const doc = docxDocument("doc-no-folder", "hash-no-folder");
    readCheckDocImpl = () => Promise.resolve(null);
    checkItemImpl = async () => ({
      kind: "app",
      targetId: "file:no-folder",
      result: { kind: "no-folder" },
    });
    const ui = await mountButton("en", doc);
    await act(() => ui.button()?.click());
    await flushMicrotasks();
    expect(ui.card()?.querySelector('[data-testid="file-check-try-again"]')).not.toBeNull();
    expect(ui.card()?.querySelector('[data-testid="file-check-add-documents"]')).toBeNull();
    expect(ui.button()?.getAttribute("data-state")).toBe("check");
    ui.stop();
  });

  // protects=stopping an own-AI file Check reads landed marks before clearing checking and does not auto-open the card (#4374); fails_when=forced final read is skipped, button stays checking, or card auto-opens on stopped
  test("stopping an own-AI file Check lands partial counts at once without opening the card", async () => {
    const doc = docxDocument("doc-stop", "hash-stop");
    const targetId = "file:stop-1";
    const partialDoc = makeCheckDoc(
      doc.id,
      doc.contentHash,
      targetId,
      ["contradicted", "supported"],
      false,
    );
    let readCall = 0;
    readCheckDocImpl = () => {
      readCall += 1;
      return Promise.resolve(readCall === 1 ? null : partialDoc);
    };
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });

    const { useFileCheck } = await import("../../src/renderer/src/fileCheck");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { useConversations } = await import("../../src/renderer/src/conversations");
    const { installAskedAgent } = await import("../../src/renderer/src/askedAgent");
    const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
    installAskedAgent();
    await act(() => {
      useConversations.setState({ list: [], openId: null } as never);
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [doc],
        library: null,
        keptCitationTexts: [],
        settings: { language: "en", device: {} } as never,
      });
    });
    let latestMarks = 0;
    function Host() {
      const view = useFileCheck(doc.id, null);
      latestMarks = view?.marks.length ?? 0;
      return createElement(FileCheckButton, { document: doc, contentHash: null });
    }
    await act(() => mounted?.root.render(createElement(Host)));
    await flushMicrotasks();

    const button = () =>
      mounted?.container.querySelector<HTMLButtonElement>('[data-testid="note-check"]');
    const card = () =>
      mounted?.container.querySelector<HTMLElement>('[data-testid="file-check-card"]');

    await act(() => {
      button()?.click();
    });
    await flushMicrotasks();
    emit("checkDoc.changed", {
      targetId,
      of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
    });
    await act(async () => {
      vi.advanceTimersByTime(30);
    });
    emit("agents.ownCheck", {
      mindId: targetId,
      pairingId: CLAUDE_PAIRING.id,
      outcome: "stopped",
      problem: null,
    });
    await flushMicrotasks();

    expect(readCall).toBe(2);
    expect(latestMarks).toBe(2);
    expect(button()?.getAttribute("data-state")).toBe("check");
    expect(card()).toBeNull();
  });

  // protects=a failed own-AI Check on version 1 does not show Check failed on never-checked version 2 (#4374); fails_when=stale unhashed target leaks v1 failure onto v2
  test("failed own-AI Check on v1 shows plain Check on never-checked v2", async () => {
    const doc1 = docxDocument("doc-v12", "hash-v1");
    const doc2 = docxDocument("doc-v12", "hash-v2");
    const targetId = "file:doc-v12:v1";
    readCheckDocImpl = () => Promise.resolve(null);
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });
    const ui = await mountButton("en", doc1);
    await act(() => {
      ui.button()?.click();
    });
    await flushMicrotasks();
    emit("agents.ownCheck", {
      mindId: targetId,
      pairingId: CLAUDE_PAIRING.id,
      outcome: "failed",
      problem: "failed",
    });
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("failed");

    const { useAppStore } = await import("../../src/renderer/src/store");
    const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
    await act(() => {
      useAppStore.setState({ documents: [doc2] } as never);
    });
    await act(() =>
      mounted?.root.render(createElement(FileCheckButton, { document: doc2, contentHash: null })),
    );
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("check");
    expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe("Check");
    ui.stop();
  });

  test("a Check finishing after a version change does not refresh the new version", async () => {
    const first = docxDocument("doc-version-change", "version-1");
    const second = docxDocument(first.id, "version-2");
    const started = deferred<CheckItemStart>();
    const reads: CheckItem[] = [];
    readCheckDocImpl = (item) => {
      reads.push(item);
      return Promise.resolve(null);
    };
    checkItemImpl = () => started.promise;
    const ui = await mountButton("en", first);
    await act(() => ui.button()?.click());
    const { useAppStore } = await import("../../src/renderer/src/store");
    const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
    await act(() => {
      useAppStore.setState({ documents: [second] } as never);
      mounted?.root.render(createElement(FileCheckButton, { document: second, contentHash: null }));
    });
    await flushMicrotasks();
    const before = reads.length;
    await act(() =>
      started.resolve({
        kind: "app",
        targetId: "file:version-1",
        result: { kind: "checked", claims: 1, checked: 1, stop: null },
      }),
    );
    await flushMicrotasks();
    expect(reads).toHaveLength(before);
    expect(ui.button()?.getAttribute("data-state")).toBe("check");
    ui.stop();
  });

  // protects=remounting a file view while its final read is pending never flashes Check when the discarded read lands (#4374); fails_when=discarded read clears checking before the remounted view's read lands
  test("remount while final read is pending stays Checking until the remounted read lands", async () => {
    const doc = docxDocument("doc-remount", "hash-remount");
    const targetId = "file:remount";
    const mid = makeCheckDoc(
      doc.id,
      doc.contentHash,
      targetId,
      ["contradicted", "supported"],
      false,
    );
    const fin = makeCheckDoc(
      doc.id,
      doc.contentHash,
      targetId,
      ["contradicted", "contradicted", "supported", "supported", "supported", "supported"],
      true,
    );
    let n = 0;
    let phase: "mid" | "final" = "mid";
    const pend: { resolve: (d: CheckDoc | null) => void }[] = [];
    readCheckDocImpl = () => {
      n += 1;
      if (phase === "mid") return Promise.resolve(n === 1 ? null : mid);
      return new Promise<CheckDoc | null>((resolve) => pend.push({ resolve }));
    };
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });
    let ui = await mountButton("en", doc);
    await act(() => {
      ui.button()?.click();
    });
    await flushMicrotasks();
    emit("checkDoc.changed", {
      targetId,
      of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });

    phase = "final";
    emit("agents.ownCheck", {
      mindId: targetId,
      pairingId: CLAUDE_PAIRING.id,
      outcome: "landed",
      problem: null,
    });
    await flushMicrotasks();
    expect(pend).toHaveLength(1);
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    // Unmount and remount while the first final read is still in flight.
    ui.stop();
    await act(() => mounted?.root.render(null));
    await flushMicrotasks();
    ui = await mountButton("en", doc);
    await flushMicrotasks();
    expect(pend).toHaveLength(2);
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    // First (discarded) read resolves: button must stay Checking, never flash Check.
    pend[0]?.resolve(fin);
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    // Remounted view's read resolves: goes directly to final counts.
    pend[1]?.resolve(fin);
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("look");
    expect(ui.button()?.querySelector(".note-check-words")?.textContent?.trim()).toBe(
      "2 need a look",
    );
    expect(ui.history.some((each) => each.state === "check")).toBe(false);
    ui.stop();
  });

  // protects=a timed-out final read does not present mid-run counts as final (#4374); fails_when=the last state is shown as if it were complete
  test("a hung final read shows a problem until its results arrive", async () => {
    const { FINAL_READ_TIMEOUT_MS } = await import("../../src/renderer/src/fileCheckStore");
    const docHung = docxDocument("doc-hung-1", "hash-hung-1");
    const targetHung = "file:hung-1";
    const midHung = makeCheckDoc(
      docHung.id,
      docHung.contentHash,
      targetHung,
      ["contradicted", "supported"],
      false,
    );
    const finalRead = deferred<CheckDoc | null>();
    const finalDoc = makeCheckDoc(
      docHung.id,
      docHung.contentHash,
      targetHung,
      ["contradicted", "contradicted", "supported"],
      true,
    );
    let hungReads = 0;
    readCheckDocImpl = () => {
      hungReads += 1;
      if (hungReads === 1) return Promise.resolve(null);
      if (hungReads === 2) return Promise.resolve(midHung);
      return finalRead.promise;
    };
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId: targetHung,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const ui = await mountButton("en", docHung);
      await act(() => {
        ui.button()?.click();
      });
      await flushMicrotasks();
      emit("checkDoc.changed", {
        targetId: targetHung,
        of: { kind: "file", documentId: docHung.id, contentHash: docHung.contentHash },
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      await flushMicrotasks();
      emit("agents.ownCheck", {
        mindId: targetHung,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");

      await act(async () => {
        vi.advanceTimersByTime(FINAL_READ_TIMEOUT_MS);
      });
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("title")).toContain("Couldn’t read the results");
      expect(ui.button()?.textContent).toContain("Check failed");
      expect(ui.card()?.querySelector('[data-testid="file-check-problem"]')?.textContent).toContain(
        "Couldn’t read the results",
      );
      expect(ui.card()?.querySelector('[data-testid="file-check-try-again"]')).not.toBeNull();
      expect(ui.card()?.querySelector('[data-testid="file-health-look"]')).toBeNull();
      expect(ui.card()?.querySelector('[data-testid="file-health-toCheck"]')).toBeNull();
      expect(errorSpy.mock.calls.some((args) => String(args[0] ?? "").includes(docHung.id))).toBe(
        true,
      );
      await act(() => finalRead.resolve(finalDoc));
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("data-state")).toBe("look");
      expect(ui.button()?.getAttribute("title")).toContain("2 need a look");
      expect(ui.card()?.querySelector('[data-testid="file-check-problem"]')).toBeNull();
      ui.stop();
    } finally {
      errorSpy.mockRestore();
    }

    // A rejected final read also leaves no trustworthy final count.
    const docRej = docxDocument("doc-rej-1", "hash-rej-1");
    const targetRej = "file:rej-1";
    const midRej = makeCheckDoc(
      docRej.id,
      docRej.contentHash,
      targetRej,
      ["contradicted", "supported"],
      false,
    );
    let rejReads = 0;
    readCheckDocImpl = () => {
      rejReads += 1;
      if (rejReads === 1) return Promise.resolve(null);
      if (rejReads === 2) return Promise.resolve(midRej);
      return Promise.reject(new Error("boom"));
    };
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId: targetRej,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });
    const { useAppStore } = await import("../../src/renderer/src/store");
    const reported: unknown[] = [];
    const origReport = useAppStore.getState().reportError;
    useAppStore.setState({ reportError: (err: unknown) => reported.push(err) } as never);
    try {
      const ui = await mountButton("en", docRej);
      await act(() => {
        ui.button()?.click();
      });
      await flushMicrotasks();
      emit("checkDoc.changed", {
        targetId: targetRej,
        of: { kind: "file", documentId: docRej.id, contentHash: docRej.contentHash },
      });
      await act(async () => {
        vi.advanceTimersByTime(200);
      });
      await flushMicrotasks();
      emit("agents.ownCheck", {
        mindId: targetRej,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();
      expect(ui.button()?.getAttribute("title")).toContain("Couldn’t read the results");
      expect(ui.card()?.querySelector('[data-testid="file-check-try-again"]')).not.toBeNull();
      expect(ui.card()?.querySelector('[data-testid="file-health-look"]')).toBeNull();
      expect(reported.length).toBeGreaterThan(0);
      ui.stop();
    } finally {
      useAppStore.setState({ reportError: origReport } as never);
    }
  });

  // protects=a new run started while the previous run's final read is still in flight is not cleared when the old read settles (kills MU13, #4374); fails_when=ended omits the startedAt guard
  test("starting a new own-AI Check while prior final read is slow keeps the new run Checking", async () => {
    const doc = docxDocument("doc-restart", "hash-restart");
    const targetId = "file:restart";
    const fin = makeCheckDoc(
      doc.id,
      doc.contentHash,
      targetId,
      ["contradicted", "supported", "supported", "supported", "supported", "supported"],
      true,
    );
    const slow = deferred<CheckDoc | null>();
    let reads = 0;
    readCheckDocImpl = () => {
      reads += 1;
      return reads === 1 ? Promise.resolve(null) : slow.promise;
    };
    checkItemImpl = async () => ({
      kind: "own-ai",
      targetId,
      start: { kind: "started", pairing: CLAUDE_PAIRING },
    });
    const ui = await mountButton("en", doc);
    await act(() => {
      ui.button()?.click();
    });
    await flushMicrotasks();
    // Run 1 finishes, triggering slow final read.
    emit("agents.ownCheck", {
      mindId: targetId,
      pairingId: CLAUDE_PAIRING.id,
      outcome: "landed",
      problem: null,
    });
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");

    // Advance fake clock so Run 2 gets a distinct startedAt timestamp and start Run 2.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const { heardOwnCheckStarted } = await import("../../src/renderer/src/askedAgent");
    await act(() => {
      heardOwnCheckStarted({
        mindId: targetId,
        pairing: CLAUDE_PAIRING,
        at: new Date().toISOString(),
      });
    });
    await flushMicrotasks();

    // Run 1's slow final read finally settles: Run 2 must stay Checking!
    slow.resolve(fin);
    await flushMicrotasks();
    expect(ui.button()?.getAttribute("data-state")).toBe("checking");
    ui.stop();
  });

  // protects=useHealth counts headings when verification is present and omits them on a plain Note (kills MU8, #4374); fails_when=NoteHealth stops passing headings: verificationOf(doc) !== null
  test("useHealth counts headings only for verified file docs and omits them for Notes", async () => {
    const { getSchema } = await import("@tiptap/core");
    const { EditorState } = await import("@tiptap/pm/state");
    const { useHealth } = await import("../../src/renderer/src/editor/NoteHealth");
    const { noteExtensions } = await import("../../src/renderer/src/editor/noteSchema");
    const { useAppStore } = await import("../../src/renderer/src/store");
    const schema = getSchema(noteExtensions());
    const pmDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2, [BLOCK_ID_ATTRIBUTE]: "h-1" },
          content: [
            { type: "text", text: "The 07:40 crossing carried 412 passengers in Q3 2026." },
          ],
        },
        {
          type: "paragraph",
          attrs: { [BLOCK_ID_ATTRIBUTE]: "p-1" },
          content: [{ type: "text", text: "Weekday freight vans share the sole ramp." }],
        },
      ],
    });
    const fakeEditor = {
      isDestroyed: false,
      state: EditorState.create({ doc: pmDoc }),
      view: null,
      on: () => undefined,
      off: () => undefined,
    } as unknown as Editor;

    await act(() => {
      useAppStore.setState({
        status: { kind: "ready" },
        documents: [],
        library: null,
        keptCitationTexts: [],
        settings: { language: "en", device: {} } as never,
      });
    });

    const emptySet = new Set<string>();
    let observedToCheck = -1;
    function Probe({ ydoc }: { ydoc: Y.Doc }) {
      const { health } = useHealth(fakeEditor, emptySet, emptySet, emptySet, emptySet, ydoc, false);
      observedToCheck = health.toCheck.length;
      return null;
    }

    const fileDoc = new Y.Doc();
    writeVerification(fileDoc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-nh",
      documentName: "Briefing.docx",
      pages: { "h-1": 1, "p-1": 1 },
      claims: null,
      comments: false,
    });
    await act(() => mounted?.root.render(createElement(Probe, { ydoc: fileDoc })));
    expect(observedToCheck).toBe(2);

    const noteDoc = new Y.Doc();
    await act(() => mounted?.root.render(createElement(Probe, { ydoc: noteDoc })));
    expect(observedToCheck).toBe(1);

    fileDoc.destroy();
    noteDoc.destroy();
  });

  describe("a check the window reads slowly (#4972)", () => {
    const doc = docxDocument("doc-slow", "hash-slow");
    const targetId = "file:slow";
    let asked = 0;
    let read = 0;

    const landed = () =>
      emit("checkDoc.changed", {
        targetId,
        of: { kind: "file", documentId: doc.id, contentHash: doc.contentHash },
      });
    const wait = async (ms: number) => {
      await act(async () => {
        vi.advanceTimersByTime(ms);
      });
      await flushMicrotasks();
    };

    /** The file's button and its marks, both reading its check, each reading taking the window `ms`. */
    async function running(ms: number) {
      asked = 0;
      read = 0;
      readCheckDocImpl = async () => {
        asked += 1;
        return makeCheckDoc(doc.id, doc.contentHash, targetId, ["contradicted"], false);
      };
      checkItemImpl = async () => ({
        kind: "own-ai",
        targetId,
        start: { kind: "started", pairing: CLAUDE_PAIRING },
      });
      const replyDoc = await import("../../src/renderer/src/replyDoc");
      const { evaluateCheck } = replyDoc;
      const clock = performance.now.bind(performance);
      let spent = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock() + spent);
      vi.spyOn(replyDoc, "evaluateCheck").mockImplementation((...given) => {
        read += 1;
        spent += ms;
        return evaluateCheck(...given);
      });
      const { FileCheckButton } = await import("../../src/renderer/src/viewer/FileCheckButton");
      const { useFileCheck } = await import("../../src/renderer/src/fileCheck");
      const Marks = () => createElement("i", null, useFileCheck(doc.id, null)?.marks.length);
      const show = (marks: number) =>
        act(() =>
          mounted?.root.render(
            createElement(
              Fragment,
              null,
              createElement(FileCheckButton, { document: doc, contentHash: null }),
              ...Array.from({ length: marks }, (_, key) => createElement(Marks, { key })),
            ),
          ),
        );
      const ui = await mountButton("en", doc);
      await show(1);
      const { heardOwnCheckStarted } = await import("../../src/renderer/src/askedAgent");
      await act(() => {
        heardOwnCheckStarted({
          mindId: targetId,
          pairing: CLAUDE_PAIRING,
          at: new Date().toISOString(),
        });
      });
      await wait(10_000);
      asked = 0;
      read = 0;
      landed();
      await wait(150);
      expect({ asked, read }).toEqual({ asked: 1, read: 1 });
      return { ui, show };
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    // protects=a change to a file's check is read once for its button and its marks (#4972); fails_when=each place that shows the check reads it again
    // protects=the window is free five times as long as a slow reading took it (#4972); fails_when=results landing one after another have it read without a pause
    test("a slow reading is made once for every place and leaves a pause after it", async () => {
      await running(400);
      for (let at = 0; at < 9; at++) {
        landed();
        await wait(200);
      }
      expect({ asked, read }).toEqual({ asked: 1, read: 1 });
      await wait(200);
      expect({ asked, read }).toEqual({ asked: 2, read: 2 });
    });

    test("a quick reading leaves none", async () => {
      await running(90);
      landed();
      await wait(150);
      expect({ asked, read }).toEqual({ asked: 2, read: 2 });
    });

    // protects=the pause of a slow reading (#4972); fails_when=a result that lands while the reading is on its way has it made again at once
    test("a result that lands while a slow reading is on its way waits too", async () => {
      await running(400);
      const slow = deferred<CheckDoc | null>();
      const now = readCheckDocImpl;
      readCheckDocImpl = async (item) => {
        const found = await now(item);
        await slow.promise;
        return found;
      };
      landed();
      await wait(2_000);
      expect(asked).toBe(2);
      landed();
      await wait(400);
      expect(asked).toBe(2);
      slow.resolve(null);
      await flushMicrotasks();
      await wait(1_900);
      expect({ asked, read }).toEqual({ asked: 2, read: 2 });
      await wait(200);
      expect(asked).toBe(3);
    });

    // protects=what the User does shows the check as it is now (#4972); fails_when=it waits for the pause of a slow reading
    test.each<{
      what: string;
      act: (made: Awaited<ReturnType<typeof running>>) => Promise<void> | void;
    }>([
      {
        what: "opening its card",
        act: ({ ui }) =>
          act(() => {
            ui.button()?.click();
          }),
      },
      {
        what: "opening a sentence's card",
        act: async () => {
          const { setOpenClaim } = await import("../../src/renderer/src/checks");
          await act(() => setOpenClaim(targetId, "chk-1"));
        },
      },
      { what: "showing the file in another place", act: ({ show }) => show(2) },
      {
        what: "pressing Check",
        act: async () => {
          const { pressCheck } = await import("../../src/renderer/src/itemCheck");
          await act(async () => {
            await pressCheck({ kind: "file", documentId: doc.id });
          });
        },
      },
      {
        what: "Stop",
        act: async () => {
          const { stopItemCheck } = await import("../../src/renderer/src/itemCheck");
          await act(() => stopItemCheck({ kind: "file", documentId: doc.id }));
        },
      },
      ...(["landed", "stopped", "failed"] as const).map((outcome) => ({
        what: `a check that ends, ${outcome}`,
        act: () =>
          emit("agents.ownCheck", {
            mindId: targetId,
            pairingId: CLAUDE_PAIRING.id,
            outcome,
            problem: null,
          }),
      })),
      {
        what: "a check asked for in the AI's own chat that ends",
        act: () =>
          emit("agents.askedCheckEnded", {
            mindId: targetId,
            pairingId: CLAUDE_PAIRING.id,
            outcome: "landed",
            problem: null,
          }),
      },
    ])("$what reads what waits at once", async ({ act }) => {
      const made = await running(400);
      landed();
      await wait(150);
      expect(asked).toBe(1);
      await act(made);
      await flushMicrotasks();
      expect({ asked, read }).toEqual({ asked: 2, read: 2 });
    });

    test("what lands after a check has ended doesn't wait", async () => {
      await running(400);
      emit("agents.ownCheck", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        outcome: "landed",
        problem: null,
      });
      await flushMicrotasks();
      landed();
      await wait(150);
      expect({ asked, read }).toEqual({ asked: 3, read: 3 });
    });

    // protects=the running count beside marks that are a pause behind (#4972); fails_when=it says what was found, which the marks don't show yet
    test("the running count says how far the check is, not what it found", async () => {
      const { ui } = await running(400);
      emit("agents.ownCheckProgress", {
        mindId: targetId,
        pairingId: CLAUDE_PAIRING.id,
        done: 4,
        total: 6,
      });
      landed();
      await wait(150);
      expect(asked).toBe(1);
      expect(ui.button()?.getAttribute("data-state")).toBe("checking");
      expect(ui.history.at(-1)?.words).toBe("Checking… 4 of 6");
    });
  });
});
