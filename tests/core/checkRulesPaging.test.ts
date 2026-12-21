import { describe, expect, it, vi } from "vitest";
import {
  createCheckRulesTracker,
  RULES_TASK_TTL_MS,
  splitRulesAtParagraphs,
} from "../../src/core/agents/checkRulesPaging";
import { DEFAULT_RESULT_BOUND, resultFits } from "../../src/core/agents/resultBound";
import { translate } from "../../src/shared/i18n";

const BOUND_BYTES = 3_000;
const fits = (result: object): boolean =>
  Buffer.byteLength(JSON.stringify(result), "utf8") <= BOUND_BYTES;

function makeTracker(bytes: number) {
  let nextTask = 0;
  const bound = { tokens: DEFAULT_RESULT_BOUND.tokens, bytes };
  const tracker = createCheckRulesTracker({
    bound,
    fits: (result) => resultFits(result, bound),
    withNarrowRules: (rules) => rules,
    joinLeft: (...parts) => {
      const kept = parts.filter((each): each is string => Boolean(each));
      return kept.length > 0 ? kept.join(" ") : undefined;
    },
    t: (key, params) => translate("en", key, params),
    newTask: () => `task-${++nextTask}`,
  });
  return { bound, tracker };
}

describe("check rules split at paragraphs (#4339)", () => {
  // protects=Part 1 carries the held results' facts beside its rules and stays inside the bound; fails_when=parts are sized with the last part's message only
  it("sizes Part 1 with what only Part 1 carries", () => {
    const rules = Array.from({ length: 40 }, (_, i) => `Rule ${i + 1}: ${"x".repeat(200)}`).join(
      "\n",
    );
    const facts = "IncarnaMind holds 8 results of this check. ".repeat(15);
    const build = (how: string, part: number, total: number) => ({
      how,
      more: `${part === 1 ? facts : ""}Part ${part} of ${total} of the rules.`,
    });
    const parts = splitRulesAtParagraphs(rules, build, fits);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("\n")).toBe(rules);
    for (const [index, part] of parts.entries()) {
      expect(fits(build(part, index + 1, parts.length))).toBe(true);
    }
  });

  // protects=#4339 item 4: a call for Note B carrying Note A's part task restarts Note B at Part 1 without deleting Note A's pending chain; fails_when=commit deletes another Note's pending entry by part.from
  it("does not delete another Note's pending chain when a call carries its task", () => {
    const { tracker } = makeTracker(10_000);
    const need = {
      given: false,
      folderId: null,
      framed: false,
      sheets: false,
      notRead: false,
      rows: false,
    };
    const { how, sent } = tracker.howFor("note-a", need, "call");
    const single = (mindId: string, task: string) => ({
      mindId,
      title: mindId,
      task,
      how,
      sentences: [],
      more: "alone",
    });

    const a1 = tracker.deliverAlone({
      mindId: "note-a",
      rules: how,
      sent,
      singleResult: single("note-a", "seed-a1"),
      from: undefined,
      call: "check_mind_yourself",
    });
    tracker.commit(a1.rules);
    expect(a1.result.more).toContain("Part 1 of 2");

    // Note B passes Note A's Part 1 task: Note B must start at Part 1 and leave Note A's chain intact.
    const b1 = tracker.deliverAlone({
      mindId: "note-b",
      rules: how,
      sent,
      singleResult: single("note-b", "seed-b1"),
      from: a1.result.task,
      call: "check_mind_yourself",
    });
    tracker.commit(b1.rules);
    expect(b1.result.more).toContain("Part 1 of 2");

    // Note A's own Part 1 task still advances cleanly to Part 2.
    const a2 = tracker.deliverAlone({
      mindId: "note-a",
      rules: how,
      sent,
      singleResult: single("note-a", "seed-a2"),
      from: a1.result.task,
      call: "check_mind_yourself",
    });
    tracker.commit(a2.rules);
    expect(a2.result.more).toContain("Part 2 of 2");
  });

  // protects=#4339 items 3 and 5: whole rulesAlone delivery is linked by task like lastParts, cleared on Check end, and recorded as a rules-only task; fails_when=takeAfterAlone succeeds without the returned task, Check end leaves rulesAlone behind, or whole rulesAlone is absent from rulesOnlyCall
  it("links rulesAlone by task, forgets it on Check end, and marks it rules-only", () => {
    const { tracker } = makeTracker(DEFAULT_RESULT_BOUND.bytes);
    const need = {
      given: false,
      folderId: null,
      framed: false,
      sheets: false,
      notRead: false,
      rows: false,
    };
    const { how, sent } = tracker.howFor("note-a", need, "call");
    const delivered = tracker.deliverAlone({
      mindId: "note-a",
      rules: how,
      sent,
      singleResult: {
        mindId: "note-a",
        title: "Note A",
        task: "alone-task-a",
        how,
        sentences: [],
        more: "rules alone",
      },
      from: undefined,
      call: "check_mind_yourself",
    });
    tracker.commit(delivered.rules);

    expect(delivered.result.task).not.toBe("alone-task-a");
    expect(tracker.rulesOnlyCall(delivered.result.task)).toBe("check_mind_yourself");
    expect(tracker.takeAfterAlone("note-a", undefined)).toBe(false);
    expect(tracker.takeAfterAlone("note-a", "wrong-task")).toBe(false);
    expect(tracker.takeAfterAlone("note-b", delivered.result.task)).toBe(false);
    expect(tracker.takeAfterAlone("note-a", delivered.result.task)).toBe(true);
    expect(tracker.takeAfterAlone("note-a", delivered.result.task)).toBe(false);

    // Ending Note A's Check clears Note A's unused rulesAlone task without touching Note B's.
    const a2 = tracker.deliverAlone({
      mindId: "note-a",
      rules: how,
      sent,
      singleResult: {
        mindId: "note-a",
        title: "Note A",
        task: "alone-task-a2",
        how,
        sentences: [],
        more: "rules alone",
      },
      from: undefined,
      call: "check_mind_yourself",
    });
    const b1 = tracker.deliverAlone({
      mindId: "note-b",
      rules: how,
      sent,
      singleResult: {
        mindId: "note-b",
        title: "Note B",
        task: "alone-task-b1",
        how,
        sentences: [],
        more: "rules alone",
      },
      from: undefined,
      call: "check_mind_yourself",
    });
    tracker.commit(a2.rules);
    tracker.commit(b1.rules);
    tracker.commit({ mindId: "note-a", ended: true });

    expect(tracker.takeAfterAlone("note-a", a2.result.task)).toBe(false);
    expect(tracker.takeAfterAlone("note-b", b1.result.task)).toBe(true);
  });

  // protects=#4339 item 6: abandoned pending, lastParts, rulesAlone, and rulesOnlyTasks entries expire after RULES_TASK_TTL_MS; fails_when=entries live forever or expire before the TTL
  it("expires abandoned rules task entries on a fake clock", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-20T00:00:00Z"));
      const need = {
        given: false,
        folderId: null,
        framed: false,
        sheets: false,
        notRead: false,
        rows: false,
      };

      const parted = makeTracker(10_000).tracker;
      const { how, sent } = parted.howFor("note-p", need, "call");
      const single = (mindId: string, task: string) => ({
        mindId,
        title: mindId,
        task,
        how,
        sentences: [],
        more: "alone",
      });

      const p1 = parted.deliverAlone({
        mindId: "note-p",
        rules: how,
        sent,
        singleResult: single("note-p", "seed-p1"),
        from: undefined,
        call: "check_mind_yourself",
      });
      parted.commit(p1.rules);
      const q1 = parted.deliverAlone({
        mindId: "note-q",
        rules: how,
        sent,
        singleResult: single("note-q", "seed-q1"),
        from: undefined,
        call: "check_mind_yourself",
      });
      parted.commit(q1.rules);
      const q2 = parted.deliverAlone({
        mindId: "note-q",
        rules: how,
        sent,
        singleResult: single("note-q", "seed-q2"),
        from: q1.result.task,
        call: "check_mind_yourself",
      });
      parted.commit(q2.rules);

      const whole = makeTracker(DEFAULT_RESULT_BOUND.bytes).tracker;
      const wHow = whole.howFor("note-w", need, "call");
      const w1 = whole.deliverAlone({
        mindId: "note-w",
        rules: wHow.how,
        sent: wHow.sent,
        singleResult: {
          mindId: "note-w",
          title: "Note W",
          task: "alone-w1",
          how: wHow.how,
          sentences: [],
          more: "rules alone",
        },
        from: undefined,
        call: "check_mind_yourself",
      });
      whole.commit(w1.rules);

      // Still valid right before expiry.
      vi.advanceTimersByTime(RULES_TASK_TTL_MS - 1);
      expect(parted.rulesOnlyCall(p1.result.task)).toBe("check_mind_yourself");
      expect(parted.rulesOnlyCall(q2.result.task)).toBe("check_mind_yourself");
      expect(whole.rulesOnlyCall(w1.result.task)).toBe("check_mind_yourself");

      // Past expiry: abandoned pending, lastParts, rulesAlone, and rulesOnlyTasks are all evicted.
      vi.advanceTimersByTime(2);
      expect(parted.rulesOnlyCall(p1.result.task)).toBeUndefined();
      expect(parted.rulesOnlyCall(q2.result.task)).toBeUndefined();
      expect(whole.rulesOnlyCall(w1.result.task)).toBeUndefined();
      expect(parted.takeAfterAlone("note-q", q2.result.task)).toBe(false);
      expect(whole.takeAfterAlone("note-w", w1.result.task)).toBe(false);

      const pRetry = parted.deliverAlone({
        mindId: "note-p",
        rules: how,
        sent,
        singleResult: single("note-p", "seed-p2"),
        from: p1.result.task,
        call: "check_mind_yourself",
      });
      expect(pRetry.result.more).toContain("Part 1 of 2");
    } finally {
      vi.useRealTimers();
    }
  });
});
