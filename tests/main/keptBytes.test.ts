/**
 * Direct boundary tests for `keptBytes` (#3955): what a Note's conversation keeps of each step it
 * is told, as `ownAiConversations` keeps it, and what a message counted whole already covers.
 */
import { describe, expect, it } from "vitest";
import { keptBytes } from "../../src/main/keptBytes";

const ENTRY = 64;
/** What `kept` counts once `steps` run, each outside a whole message. */
const count = (steps: (kept: ReturnType<typeof keptBytes>) => void) => {
  let max = 0;
  for (;;) {
    const kept = keptBytes(max);
    steps(kept);
    if (!kept.over) return max;
    max += 1;
  }
};

describe("what a run counts of the steps a Note's conversation keeps (#3955)", () => {
  // protects=words that go on from the last step grow it and count only what they add, while words that start anew, or follow a call of IncarnaMind's server or a step of the AI's own, are a step of their own (#3955); fails_when=a line of words counts each time it grows, or a step the conversation keeps beside the last counts only as growth
  it("counts a line of words once as it grows, and a new line whole", () => {
    expect(
      count((kept) => {
        kept.told({ kind: "said", text: "ab" });
        kept.told({ kind: "said", text: "abcd" });
      }),
    ).toBe(4 + ENTRY);
    expect(
      count((kept) => {
        kept.told({ kind: "said", text: "ab" });
        kept.told({ kind: "said", text: "xy" });
      }),
    ).toBe(2 * (2 + ENTRY));
    expect(
      count((kept) => {
        kept.told({ kind: "said", text: "ab" });
        kept.told({ kind: "tool", name: "search" });
        kept.told({ kind: "said", text: "abcd" });
      }),
    ).toBe(2 + ENTRY + 4 + ENTRY);
    expect(
      count((kept) => {
        kept.told({ kind: "said", text: "ab" });
        kept.called({ q: 1 });
        kept.told({ kind: "said", text: "abcd" });
      }),
    ).toBe(2 + ENTRY + JSON.stringify({ q: 1 }).length + ENTRY + 4 + ENTRY);
  });

  // protects=a message counted whole covers the words it repeats: the pieces counted for them as they came are let go, and what is kept of it while it is read counts no more (#3955); fails_when=words count twice once their whole message comes
  it("lets go of the words as they came once their whole message counts", () => {
    expect(
      count((kept) => {
        kept.told({ kind: "said", text: "abcd" });
        kept.read(100, () => {
          kept.told({ kind: "said", text: "abcd" });
          kept.told({ kind: "tool", name: "search", input: { q: 1 } });
          kept.add("piece");
        });
      }),
    ).toBe(100);
  });

  // protects=a step of the AI's own work counts once for its id, and what is held stays counted through a new request while what a request kept does not (#3955); fails_when=each update of a step counts again, or a new request forgets what is still held
  it("counts a step of the AI's own once, and keeps what is held through a new request", () => {
    const action = { kind: "command", value: "ls" } as const;
    const own = (id: string) => ({ kind: "own", id, action, state: "going" }) as const;
    const once = `a${JSON.stringify(action)}`.length + ENTRY;
    expect(
      count((kept) => {
        kept.told(own("a"));
        kept.told(own("a"));
      }),
    ).toBe(once);
    expect(
      count((kept) => {
        kept.told(own("a"));
        kept.hold("call x", 10);
        kept.reset();
      }),
    ).toBe(10 + "call x".length + ENTRY);
  });

  // protects=each own step's output and each thought's text count once by id, replace earlier counts for the same id rather than adding, yield to a whole message that covers them, and clear on reset (#4179); fails_when=step output or thought text goes uncounted, double-counts on replacement, or survives reset
  it("counts kept step output and thought text once per id, replacing earlier counts", () => {
    const action = { kind: "command", value: "ls" } as const;
    const once = `a${JSON.stringify(action)}`.length + ENTRY;
    expect(
      count((kept) => {
        kept.told({ kind: "own", id: "a", action, state: "going" });
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hello" });
      }),
    ).toBe(once + 5);
    expect(
      count((kept) => {
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hello" });
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hello world" });
      }),
    ).toBe(once + 11);
    expect(
      count((kept) => {
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hello world" });
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hi" });
      }),
    ).toBe(once + 2);
    expect(
      count((kept) => {
        kept.told({ kind: "thinking", id: "t1", text: "ab" });
        kept.told({ kind: "thinking", id: "t1", text: "abcdef" });
        kept.told({ kind: "thinking", id: "t2", text: "xy" });
      }),
    ).toBe(6 + ENTRY + 2 + ENTRY);
    expect(
      count((kept) => {
        kept.told({ kind: "thinking", id: "t1", text: "abcd" });
        kept.read(100, () => {
          kept.told({ kind: "thinking", id: "t1", text: "abcd", completedAt: 1 });
        });
      }),
    ).toBe(100);
    expect(
      count((kept) => {
        kept.told({ kind: "own", id: "a", action, state: "done", output: "hello" });
        kept.told({ kind: "thinking", id: "t1", text: "abcd" });
        kept.reset();
      }),
    ).toBe(0);
  });
});
