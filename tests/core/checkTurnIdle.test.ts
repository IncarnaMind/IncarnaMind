import { expect, test } from "vitest";
import { assembled, inCheckTurn } from "../../src/core/agents/passagesWithPauses";

// protects=many short inCheckTurn steps in a row while nobody is typing still yield once the idle slice budget is spent, so the first keystroke never waits behind a long stretch; fails_when=the idle fast path drops busy-time accounting and holds the event loop for hundreds of milliseconds
test("many short inCheckTurn steps with nobody typing never hold the loop long", async () => {
  let last = performance.now();
  let worst = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
    ticks += 1;
  }, 1);
  const spin = () => {
    const end = performance.now() + 4;
    while (performance.now() < end) {
      // busy-wait 4 ms to simulate a synchronous check step
    }
  };
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    worst = 0;
    ticks = 0;
    last = performance.now();
    for (let i = 0; i < 80; i += 1) {
      await inCheckTurn(spin);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ticks).toBeGreaterThan(0);
    // 80 × 4 ms = 320 ms of work; with a 15 ms idle budget the loop must turn repeatedly well under 120 ms.
    expect(worst).toBeLessThan(120);
  } finally {
    clearInterval(timer);
  }
});

// protects=every idle pause bumps turnEpoch so assembled refreshes what the agent may read and drops newly walled Documents; fails_when=an idle pause leaves turnEpoch unchanged and builds Passages from a stale scope
test("assembled refreshes read scope after an idle pause", async () => {
  let allowed = new Set(["doc-a", "doc-b"]);
  let refreshes = 0;
  const sentences = Array.from({ length: 12 }, (_, i) => ({
    n: i + 1,
    text: `Line ${i + 1}.`,
  }));
  const seenScopes: string[][] = [];
  const result = await assembled(
    sentences,
    {
      scope: ["doc-a", "doc-b"],
      search: async () => [],
      windowFor: () => ({ start: 0, end: 0, location: null }),
      refreshScope: () => {
        refreshes += 1;
        return {
          inScope: new Set(allowed),
          formatWindow: () => ({
            ref: "p",
            passageId: "p",
            documentId: "d",
            document: "d",
            location: null,
            text: "",
          }),
          resolveCited: () => [],
        };
      },
    },
    Date.now(),
    (sentence, at, state) => {
      const end = performance.now() + 5;
      while (performance.now() < end) {
        // spend 5 ms per sentence so idle budget triggers pauses
      }
      if (at === 3 && allowed.has("doc-b")) {
        allowed = new Set(["doc-a"]);
      }
      seenScopes.push([...state.inScope]);
      return { sentence, passages: [], cites: [] };
    },
  );
  expect(refreshes).toBeGreaterThan(1);
  expect(result).toHaveLength(sentences.length);
  // After restart on scope shrink, the final pass must never see doc-b.
  const lastPass = seenScopes.slice(-sentences.length);
  expect(lastPass.every((docs) => docs.length === 1 && docs[0] === "doc-a")).toBe(true);
});
