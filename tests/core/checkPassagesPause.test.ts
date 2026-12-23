/** The Passages a part of a check is given, made with pauses for the rest of the app (#5048). */
import { expect, test } from "vitest";
import type { AgentCheckSentence } from "../../src/core/agents/access/checkTypes";
import type { AgentPassage } from "../../src/core/agents/access/readTypes";
import { PassageStatements } from "../../src/core/agents/passageStatements";
import { resolveCheckTaskPassages } from "../../src/core/agents/workbookRowPassages";

const found = ["ledger", "salaries"].map((documentId, index) => ({
  passageId: `${documentId}-1`,
  documentId,
  rank: index + 1,
  text: `The ${documentId} say 40 crates.`,
}));
const sentences: AgentCheckSentence[] = Array.from({ length: 6 }, (_, at) => ({
  n: at + 1,
  text: `Depot ${at + 1} handled 40 crates.`,
}));

const busyFor = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until);
};

// protects=making the Passages of one part of a check leaves room for the recording and the User's typing between its sentences, and a Document the agent may no longer read by then is in none of them; fails_when=the part is made in one stretch, or it carries a Passage of a Document taken away during a pause
test("a part's Passages are made with pauses, and by what the agent may read after each", async () => {
  let mayRead = new Set(["ledger", "salaries"]);
  let pauses = 0;
  const other = setInterval(() => {
    pauses += 1;
    if (pauses === 2) mayRead = new Set(["ledger"]);
  }, 1);
  const given = await resolveCheckTaskPassages(sentences, {
    scope: ["ledger", "salaries"],
    frameById: new Map(),
    search: async () => found,
    windowFor: (passage) => {
      busyFor(12);
      return { start: 0, end: passage.text.length };
    },
    locationOf: () => null,
    passagesOf: () => [],
    statements: new PassageStatements<(typeof found)[number]>(),
    refreshScope: () => ({
      inScope: mayRead,
      formatWindow: ({ passageId, documentId, text }) =>
        ({ passageId, documentId, text }) as unknown as AgentPassage,
      resolveCited: (all) => all.map((sentence) => ({ sentence, cited: [], cites: [] })),
    }),
  });
  clearInterval(other);

  expect(pauses).toBeGreaterThan(3);
  expect(given.map(({ sentence }) => sentence.n)).toEqual([1, 2, 3, 4, 5, 6]);
  for (const { passages } of given)
    expect(passages.map(({ documentId }) => documentId)).toEqual(["ledger"]);
});
