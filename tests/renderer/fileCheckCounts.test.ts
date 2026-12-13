import { act, createElement } from "react";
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
      listAgentPairings: async () => [CLAUDE_PAIRING],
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
      expect(supportedCount).toBe(2);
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
});
