import { describe, expect, it } from "vitest";
import type { AgentCheckSentence, AgentPassage } from "../../src/core/agents/access";
import { attachPreloadOfferPassages } from "../../src/core/agents/preloadCheckPassages";
import {
  createPreparedPreloadDelivery,
  resolvePreparedPreloadDelivery,
} from "../../src/core/agents/preloadDelivery";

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
});
