import { describe, expect, it } from "vitest";
import type { AgentCheckSentence, AgentPassage } from "../../src/core/agents/access";
import { createCheckRulesTracker } from "../../src/core/agents/checkRulesPaging";
import { attachPreloadOfferPassages } from "../../src/core/agents/preloadCheckPassages";
import {
  createPreparedPreloadDelivery,
  resolvePreparedPreloadDelivery,
} from "../../src/core/agents/preloadDelivery";
import { DEFAULT_RESULT_BOUND, resultFits } from "../../src/core/agents/resultBound";

const sentence: AgentCheckSentence = {
  n: 1,
  text: "Northwind reported Q3 revenue of $48.2 million.",
};
const passage: AgentPassage = {
  passageId: "passage-1",
  documentId: "doc-1",
  document: "Northwind Q3",
  location: null,
  text: "Northwind reported Q3 revenue of $48.2 million.",
};

describe("the rules recorded with a whole-Note Check offer (#4341)", () => {
  // protects=the plain offer a request falls back to keeps the rules it was drawn with, not the rules with Passages that replace them once the Passages fit (#4341); fails_when=the plain offer is recorded with the rules of the offer with Passages
  it("keeps the plain offer's own rules when the offer with Passages replaces them", async () => {
    let rules = "plain rules";
    let plainRules: string | undefined;
    const attached = await attachPreloadOfferPassages({
      loadEntries: async () => [{ sentence, passages: [passage], cites: [] }],
      onLoadError: (error) => {
        throw error;
      },
      givenHow: () => ({
        how: "rules with Passages",
        commit: () => {
          rules = "rules with Passages";
        },
      }),
      makeCandidate: (sentences, how, passages) => ({ sentences, how, passages }),
      plainSentences: [sentence],
      plainHow: "plain rules",
      onPlainFallback: () => {
        plainRules = rules;
      },
      resultFits: () => true,
    });
    expect(attached?.how).toBe("rules with Passages");
    expect(rules).toBe("rules with Passages");
    expect(plainRules).toBe("plain rules");
  });

  // protects=an offer with no room for a workbook's row of the period is sent with the Passages it always had (#5038); fails_when=the row makes the whole offer go without Passages, or takes the place of one
  it("leaves a period's row out of an offer it has no room for", async () => {
    const row: AgentPassage = {
      passageId: "row-1",
      documentId: "doc-2",
      document: "Revenue",
      location: null,
      text: "Q3 2026\t47.9",
    };
    const attach = (room: number) =>
      attachPreloadOfferPassages({
        loadEntries: async () => [
          { sentence, passages: [passage, row], cites: [], ifRoom: new Set([row]) },
        ],
        onLoadError: (error) => {
          throw error;
        },
        givenHow: () => ({ how: "rules with Passages", commit: () => {} }),
        makeCandidate: (sentences, how, passages) => ({ sentences, how, passages }),
        plainSentences: [sentence],
        plainHow: "plain rules",
        onPlainFallback: () => {},
        resultFits: (value) => ((value as { passages?: unknown[] }).passages ?? []).length <= room,
      });
    const given = async (room: number) =>
      (await attach(room))?.passages?.map(({ passageId }) => passageId);
    expect(await given(2)).toEqual(["passage-1", "row-1"]);
    expect(await given(1)).toEqual(["passage-1"]);
    expect(await given(0)).toBeUndefined();
  });

  // protects=after a first attempt sent the plain offer and a second sends the offer with Passages again, what is recorded as sent follows each delivery (#4341); fails_when=the second delivery sends the offer with Passages while the plain offer's rules stay recorded
  it("records the rules of whichever offer each delivery sends", () => {
    const prepared = createPreparedPreloadDelivery(
      "mind-1",
      { title: "Q3 Brief", passages: [{ documentId: "doc-1" }] },
      { task: { task: "t1", sentences: [sentence] }, sent: "plain rules" },
      new Map([["doc-1", "v1"]]),
      "rules with Passages",
    );
    const recorded: (string | undefined)[] = [];
    const disclosed: string[][] = [];
    const callbacks = {
      onSent: (sent: string | undefined) => recorded.push(sent),
      onDisclose: (docIds: readonly string[]) => disclosed.push([...docIds]),
    };
    const reach = new Set(["doc-1"]);
    const renamed = new Map([["doc-1", "v2"]]);
    const back = new Map([["doc-1", "v1"]]);

    expect(resolvePreparedPreloadDelivery(prepared, reach, renamed, callbacks)).toBe(
      prepared.plainFallbackJson,
    );
    expect(resolvePreparedPreloadDelivery(prepared, reach, back, callbacks)).toBe(
      prepared.taskJson,
    );
    expect(resolvePreparedPreloadDelivery(prepared, reach, back, callbacks, false)).toBe(
      prepared.taskJson,
    );
    expect(recorded).toEqual(["plain rules", "rules with Passages"]);
    expect(disclosed).toEqual([["doc-1"]]);
  });

  // protects=attachPreloadOfferPassages re-reads rules after loadEntries finishes so concurrent rules state changes are reflected in the page's rules and commit (#4036); fails_when=rules captured before loadEntries resolves are returned and committed
  it("evaluates page rules after entries finish loading when rules state advances mid-load", async () => {
    let phase = "v1";
    let committed: string | null = null;
    let releaseLoad!: () => void;
    const loadStarted = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    let resolveEntries!: (
      entries: { sentence: AgentCheckSentence; passages: AgentPassage[]; cites: [] }[],
    ) => void;
    const entriesPromise = new Promise<
      { sentence: AgentCheckSentence; passages: AgentPassage[]; cites: [] }[]
    >((resolve) => {
      resolveEntries = resolve;
    });

    const pending = attachPreloadOfferPassages({
      loadEntries: () => {
        releaseLoad();
        return entriesPromise;
      },
      onLoadError: (error) => {
        throw error;
      },
      givenHow: () => {
        const snapshot = phase;
        return {
          how: `rules-${snapshot}`,
          commit: () => {
            committed = snapshot;
          },
        };
      },
      makeCandidate: (sentences, how, passages) => ({ sentences, how, passages }),
      plainSentences: [sentence],
      plainHow: "plain rules",
      resultFits: () => true,
    });

    await loadStarted;
    phase = "v2";
    resolveEntries([{ sentence, passages: [passage], cites: [] }]);
    const attached = await pending;
    expect(attached?.how).toBe("rules-v2");
    expect(committed).toBe("v2");
  });

  // protects=attachPreloadOfferPassages checks resultFits against the post-load rules so a page falls back cleanly if updated rules no longer fit (#4036); fails_when=stale shorter pre-load rules bypass resultFits
  it("falls back to plain when rules updated during entry loading no longer fit", async () => {
    let rules = "short-rules";
    let committed = false;
    let releaseLoad!: () => void;
    const loadStarted = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    let resolveEntries!: (
      entries: { sentence: AgentCheckSentence; passages: AgentPassage[]; cites: [] }[],
    ) => void;
    const entriesPromise = new Promise<
      { sentence: AgentCheckSentence; passages: AgentPassage[]; cites: [] }[]
    >((resolve) => {
      resolveEntries = resolve;
    });

    const pending = attachPreloadOfferPassages({
      loadEntries: () => {
        releaseLoad();
        return entriesPromise;
      },
      onLoadError: (error) => {
        throw error;
      },
      givenHow: () => {
        const current = rules;
        return {
          how: current,
          commit: () => {
            committed = true;
          },
        };
      },
      makeCandidate: (sentences, how, passages) => ({ sentences, how, passages }),
      plainSentences: [sentence],
      plainHow: "plain rules",
      resultFits: (candidate) => JSON.stringify(candidate).length < 500,
    });

    await loadStarted;
    rules = "R".repeat(600);
    resolveEntries([{ sentence, passages: [passage], cites: [] }]);
    const attached = await pending;
    expect(attached).toBeNull();
    expect(committed).toBe(false);
  });

  // protects=a handed plain fallback page keeps givenPassages true so later pages still try Passages when they fit, while a new non-handed call resets it (#4036); fails_when=committing a handed plain fallback wipes givenPassages to false
  it("keeps givenPassages across a handed plain fallback while printing plain rules on that page", () => {
    const tracker = createCheckRulesTracker({
      bound: DEFAULT_RESULT_BOUND,
      fits: (result) => resultFits(result, DEFAULT_RESULT_BOUND),
      withNarrowRules: (rules) => rules,
      joinLeft: (...parts) => parts.filter(Boolean).join("\n") || undefined,
      t: (key) => String(key),
      newTask: () => "t-rules",
    });
    const base = { folderId: "f1", framed: false, sheets: false, notRead: false, rows: false };

    const page1 = tracker.howFor("mind-1", { ...base, given: true }, "call");
    tracker.commit({ mindId: "mind-1", sent: page1.sent });
    expect(tracker.givenPassages("mind-1")).toBe(true);

    // Page 2 falls back to plain: prints plain rules (no givenFirst wording) yet keeps givenPassages true.
    const page2Plain = tracker.howFor("mind-1", { ...base, given: false }, "handed");
    expect(page2Plain.how).not.toContain("from this task's `passages`");
    expect(page2Plain.sent?.given).toBe(true);
    tracker.commit({ mindId: "mind-1", sent: page2Plain.sent });
    expect(tracker.givenPassages("mind-1")).toBe(true);

    // Page 3 can try Passages again and receive Passage rules.
    const page3Given = tracker.howFor("mind-1", { ...base, given: true }, "handed");
    expect(page3Given.how).toContain("from this task's `passages`");
    tracker.commit({ mindId: "mind-1", sent: page3Given.sent });
    expect(tracker.givenPassages("mind-1")).toBe(true);

    // A fresh non-handed plain call resets givenPassages to false.
    const freshCall = tracker.howFor("mind-1", { ...base, given: false }, "call");
    tracker.commit({ mindId: "mind-1", sent: freshCall.sent });
    expect(tracker.givenPassages("mind-1")).toBe(false);
  });
});
