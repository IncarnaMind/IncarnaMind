import { describe, expect, test } from "vitest";
import type { Reranker } from "../../src/core";
import {  setUpWithDocuments } from "../helpers/citations";
import { type ModelCall, scriptedModel } from "../helpers/models";

const TIDES = {
  name: "Tides.txt",
  contents: "Spring tides happen at new moon and at full moon.\n",
};

function countingReranker() {
  const reranked: string[] = [];
  const reranker: Reranker = async (query, candidates) => {
    reranked.push(query);
    return [...candidates];
  };
  return { reranked, reranker };
}

const searchingModel = () =>
  scriptedModel((call: ModelCall) => {
    if (call.tools.length === 0) {
      return { text: JSON.stringify({ answer: "Spring tides come at new moon.", citations: [] }) };
    }
    return call.results.length === 0
      ? { calls: [{ tool: "search_documents", input: { query: "spring tides" } }] }
      : { text: "Spring tides come at new moon." };
  });


describe("Which searches rerank", () => {


  test("a check's search reranks", async () => {
    const { reranked, reranker } = countingReranker();
    const { core } = await setUpWithDocuments(searchingModel(), [TIDES], { reranker });

    const found = await core.searchEvidence("spring tides");

    expect(found.passages.length).toBeGreaterThan(0);
    expect(reranked).toEqual(["spring tides"]);
  });
});

