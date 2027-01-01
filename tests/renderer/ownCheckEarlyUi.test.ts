/**
 * Window-side behaviour for background Check early checking marks and live progress (#4036):
 * - `resolveEarlySentence` follows edits before a held sentence and drops marks immediately when
 *   the sentence is edited or deleted (in English and Simplified Chinese, with duplicate sentences).
 * - Two Notes checking concurrently keep `useEarlyChecks` and `useAgentAsked` strictly isolated,
 *   showing each window only its own marks and `done / total` count in EN and ZH.
 */
import { getSchema } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPairing, CoreEventListener, CoreEventName } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { translate } from "../../src/shared/i18n";

const { listeners } = vi.hoisted(() => ({
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
}));

function emit<E extends CoreEventName>(event: E, payload: unknown): void {
  for (const listener of listeners.get(event) ?? []) listener(payload);
}

vi.mock("../../src/renderer/src/core", () => ({
  core: {
    on: <E extends CoreEventName>(event: E, listener: CoreEventListener<E>) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as (payload: unknown) => void);
      listeners.set(event, set);
      return () => set.delete(listener as (payload: unknown) => void);
    },
  },
  files: {},
}));

import {
  heardOwnAiStart,
  heardOwnCheckStarted,
  installAskedAgent,
  useAgentAsked,
} from "../../src/renderer/src/askedAgent";
import { installEarlyChecks, useEarlyChecks } from "../../src/renderer/src/earlyChecks";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { cardHeadWords } from "../../src/renderer/src/editor/checkCardStage";
import {
  earlySentencesTouchChanged,
  measureEarlyMarks,
  resolveEarlySentence,
  resolveEarlySentences,
} from "../../src/renderer/src/editor/earlySentencePlace";

const schema = getSchema(noteExtensions());

const PAIRING: AgentPairing = {
  id: "pairing-claude",
  name: "Claude Code",
  client: "claude-code",
  folderIds: [],
  propose: false,
  createdAt: "2026-12-13T00:00:00.000Z",
  lastUsedAt: null,
};

function docOf(paragraphs: readonly { id: string; text: string }[]) {
  return schema.nodeFromJSON({
    type: "doc",
    content: paragraphs.map((p) => ({
      type: "paragraph",
      attrs: { id: p.id },
      content: p.text ? [{ type: "text", text: p.text }] : [],
    })),
  });
}

describe("window early checking marks and live progress (#4036)", () => {
  afterEach(() => {
    useEarlyChecks.setState({ byMind: {} });
    useAgentAsked.setState({ byKey: {} });
  });

  // protects=editing text before a held sentence moves the early checking mark with that sentence, while editing or deleting the held sentence drops the mark immediately (EN & ZH); fails_when=the checking mark sits on wrong text
  it("moves early checking marks with edits before a sentence and drops them on edit or delete (EN & ZH)", () => {
    const enFirst = "Northwind revenue reached $48.2 million.";
    const enSecond = "Operating margin reached 18.4% in Q3 2026.";
    const earlyEn = {
      from: { blockId: "p-en", offset: enFirst.length + 1 },
      to: { blockId: "p-en", offset: enFirst.length + 1 + enSecond.length },
      text: enSecond,
      occurrence: 0,
    };

    // Unedited paragraph resolves to exact sentence 2 text.
    const doc1 = docOf([{ id: "p-en", text: `${enFirst} ${enSecond}` }]);
    const r1 = resolveEarlySentence(doc1, earlyEn);
    if (!r1) throw new Error("Expected early sentence to resolve on unedited paragraph.");
    expect(doc1.textBetween(r1.from, r1.to)).toBe(enSecond);

    // Typing before sentence 2 moves the mark cleanly to the shifted text.
    const doc2 = docOf([{ id: "p-en", text: `Prefix added. ${enFirst} ${enSecond}` }]);
    const r2 = resolveEarlySentence(doc2, earlyEn);
    if (!r2) throw new Error("Expected early sentence to resolve after prefix insert.");
    expect(doc2.textBetween(r2.from, r2.to)).toBe(enSecond);
    expect(r2.from).toBe(r1.from + "Prefix added. ".length);

    // Editing a word inside sentence 2 drops the mark immediately so it never sits on wrong text.
    const doc3 = docOf([
      { id: "p-en", text: `${enFirst} Operating margin reached 19.0% in Q3 2026.` },
    ]);
    expect(resolveEarlySentence(doc3, earlyEn)).toBeNull();

    // Deleting sentence 2 or deleting its block drops the mark immediately.
    const doc4 = docOf([{ id: "p-en", text: enFirst }]);
    expect(resolveEarlySentence(doc4, earlyEn)).toBeNull();
    const doc5 = docOf([{ id: "p-other", text: enSecond }]);
    expect(resolveEarlySentence(doc5, earlyEn)).toBeNull();

    // Simplified Chinese: editing before a held sentence shifts it; deleting drops it; duplicate occurrence distinguishes instances.
    const zh1 = "青港第 1 泊位接靠船只 511 艘次。";
    const zh2 = "白湾第 2 泊位实现营收 190 万元。";
    const earlyZh = {
      from: { blockId: "p-zh", offset: zh1.length },
      to: { blockId: "p-zh", offset: zh1.length + zh2.length },
      text: zh2,
      occurrence: 0,
    };
    const zhDoc = docOf([{ id: "p-zh", text: `新增引言。${zh1}${zh2}` }]);
    const rZh = resolveEarlySentence(zhDoc, earlyZh);
    if (!rZh) throw new Error("Expected Chinese early sentence to resolve after prefix insert.");
    expect(zhDoc.textBetween(rZh.from, rZh.to)).toBe(zh2);

    const dupDoc = docOf([{ id: "p-dup", text: `${zh2}${zh2}` }]);
    const occ0 = resolveEarlySentence(dupDoc, {
      from: { blockId: "p-dup", offset: 0 },
      to: { blockId: "p-dup", offset: zh2.length },
      text: zh2,
      occurrence: 0,
    });
    const occ1 = resolveEarlySentence(dupDoc, {
      from: { blockId: "p-dup", offset: zh2.length },
      to: { blockId: "p-dup", offset: zh2.length * 2 },
      text: zh2,
      occurrence: 1,
    });
    if (!occ0 || !occ1) throw new Error("Expected duplicate sentences to resolve distinctly.");
    expect(occ0.from).toBeLessThan(occ1.from);
    expect(dupDoc.textBetween(occ1.from, occ1.to)).toBe(zh2);
  });

  // protects=two Notes checking concurrently keep early marks and live progress isolated per Note, and heardOwnAiStart never clobbers progress from agents.ownCheckStarted/Progress; fails_when=counts reset to 0/0 or leak between Notes
  it("isolates two concurrent Notes in useEarlyChecks and useAgentAsked and formats 0/total and k/total in EN and ZH", () => {
    installAskedAgent();
    const stopEarly = installEarlyChecks();
    try {
      // Note A starts with 0/200; Note B starts with 0/30.
      heardOwnCheckStarted({
        mindId: "mind-a",
        pairing: PAIRING,
        at: "2026-12-13T18:00:00.000Z",
        progress: { done: 0, total: 200 },
      });
      // core.checkItem resolving without progress preserves the existing progress rather than clobbering it.
      heardOwnAiStart("mind-a", { kind: "started", pairing: PAIRING });
      expect(useAgentAsked.getState().byKey["mind:mind-a"]?.progress).toEqual({
        done: 0,
        total: 200,
      });

      heardOwnCheckStarted({
        mindId: "mind-b",
        pairing: PAIRING,
        at: "2026-12-13T18:00:01.000Z",
        progress: { done: 0, total: 30 },
      });

      // Advance Note A to 3/200; Note B remains at 0/30.
      emit("agents.ownCheckProgress", {
        mindId: "mind-a",
        pairingId: PAIRING.id,
        done: 3,
        total: 200,
      });
      expect(useAgentAsked.getState().byKey["mind:mind-a"]?.progress).toEqual({
        done: 3,
        total: 200,
      });
      expect(useAgentAsked.getState().byKey["mind:mind-b"]?.progress).toEqual({
        done: 0,
        total: 30,
      });

      // Late checkItem IPC resolution carrying initial 0/200 never regresses progress past 3/200.
      heardOwnAiStart("mind-a", {
        kind: "started",
        pairing: PAIRING,
        progress: { done: 0, total: 200 },
      });
      expect(useAgentAsked.getState().byKey["mind:mind-a"]?.progress).toEqual({
        done: 3,
        total: 200,
      });

      // Emit early checking marks for both Notes and confirm strict per-Note isolation.
      emit("mindCheck.early", {
        mindId: "mind-a",
        requestId: "pressed-1:",
        sentences: [
          {
            from: { blockId: "a1", offset: 0 },
            to: { blockId: "a1", offset: 10 },
            text: "Claim A1.",
          },
        ],
      });
      emit("mindCheck.early", {
        mindId: "mind-b",
        requestId: "pressed-2:",
        sentences: [
          {
            from: { blockId: "b1", offset: 0 },
            to: { blockId: "b1", offset: 10 },
            text: "说法 B1。",
          },
        ],
      });
      expect(useEarlyChecks.getState().byMind["mind-a"]?.sentences).toHaveLength(1);
      expect(useEarlyChecks.getState().byMind["mind-b"]?.sentences).toHaveLength(1);

      // Clearing Note A leaves Note B untouched.
      emit("mindCheck.early", { mindId: "mind-a", requestId: "pressed-1:", sentences: [] });
      expect(useEarlyChecks.getState().byMind["mind-a"]).toBeUndefined();
      expect(useEarlyChecks.getState().byMind["mind-b"]?.sentences[0]?.text).toBe("说法 B1。");

      // Verify rendered EN and ZH Check button and card head counts for 0/200 and 3/200.
      const tEn = (
        key: Parameters<typeof translate>[1],
        params?: Parameters<typeof translate>[2],
      ) => translate("en", key, params);
      const tZh = (
        key: Parameters<typeof translate>[1],
        params?: Parameters<typeof translate>[2],
      ) => translate("zh-CN", key, params);

      const btnEn0 = checkButtonOf(
        {
          state: null,
          running: { words: "Checking in Claude Code", done: 0, total: 200 },
          asked: null,
          failed: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
        },
        tEn,
        "en",
      );
      expect(btnEn0?.kind).toBe("checking");
      expect(btnEn0?.words).toContain("0");
      expect(btnEn0?.words).toContain("200");

      const headEn3 = cardHeadWords(
        { kind: "checking", words: "Checking", done: 3, total: 200 },
        tEn,
        "en",
      );
      expect(headEn3.aside).toContain("3");
      expect(headEn3.aside).toContain("200");

      const btnZh0 = checkButtonOf(
        {
          state: null,
          running: { words: "正在 Claude Code 中核对", done: 0, total: 200 },
          asked: null,
          failed: null,
          waiting: false,
          justChecked: false,
          wholeCheck: false,
        },
        tZh,
        "zh-CN",
      );
      expect(btnZh0?.kind).toBe("checking");
      expect(btnZh0?.words).toContain("0");
      expect(btnZh0?.words).toContain("200");

      const headZh3 = cardHeadWords(
        { kind: "checking", words: "核对中", done: 3, total: 200 },
        tZh,
        "zh-CN",
      );
      expect(headZh3.aside).toContain("3");
      expect(headZh3.aside).toContain("200");
    } finally {
      stopEarly();
    }
  });

  // protects=batch early-sentence resolution matches per-sentence resolution, skips already-marked ranges, and measureEarlyMarks reuses unchanged cached boxes; fails_when=early marks are dropped or re-measured on every keystroke
  it("resolves early sentences in one pass and reuses cached boxes for unchanged marks", () => {
    const s1 = "First sentence here.";
    const s2 = "Second sentence here.";
    const s3 = "Third sentence here.";
    const doc = docOf([
      { id: "p1", text: `${s1} ${s2}` },
      { id: "p2", text: s3 },
    ]);
    const raw = [
      {
        from: { blockId: "p1", offset: 0 },
        to: { blockId: "p1", offset: s1.length },
        text: s1,
        occurrence: 0,
      },
      {
        from: { blockId: "p1", offset: s1.length + 1 },
        to: { blockId: "p1", offset: s1.length + 1 + s2.length },
        text: s2,
        occurrence: 0,
      },
      {
        from: { blockId: "p2", offset: 0 },
        to: { blockId: "p2", offset: s3.length },
        text: s3,
        occurrence: 0,
      },
    ] as const;
    const [e0, e1, e2] = raw;
    const single1 = resolveEarlySentence(doc, e0);
    const single3 = resolveEarlySentence(doc, e2);
    if (!single1 || !single3) throw new Error("Expected early sentences to resolve.");

    // Mark s2 as already landed so only s1 and s3 remain early.
    const single2 = resolveEarlySentence(doc, e1);
    if (!single2) throw new Error("Expected s2 to resolve.");
    const batch = resolveEarlySentences(doc, raw, [
      { sentence: { from: single2.from, to: single2.to } },
    ]);
    expect(batch).toEqual([single1, single3]);

    expect(earlySentencesTouchChanged(doc, raw, [{ from: 0 }])).toBe(true);
    const p2Start = doc.child(0).nodeSize;
    expect(earlySentencesTouchChanged(doc, [e0], [{ from: p2Start }])).toBe(false);

    // Unchanged marks reuse cached coordinates (with deltaShift applied below changed block) without calling readCoords.
    const readCoords = vi.fn(() => ({ top: 100, bottom: 120, at: 10 }));
    const prior = new Map([
      [`early:${single1.key}`, { middle: 15, lineTop: 5, lineBottom: 25, startLeft: 8 }],
      [`early:${single3.key}`, { middle: 65, lineTop: 55, lineBottom: 75, startLeft: 8 }],
    ]);
    const measured = measureEarlyMarks({
      sentences: batch,
      keepBoxes: true,
      heightShift: null,
      deltaShift: { from: 0, to: p2Start, deltaY: 20 },
      changed: [],
      measuredBefore: prior,
      rectTop: 0,
      readCoords,
    });
    expect(readCoords).toHaveBeenCalledTimes(1);
    expect(measured[1]?.lineTop).toBe(75);
    expect(measured[1]?.middle).toBe(85);
  });
});
