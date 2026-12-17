import { describe, expect, test } from "vitest";
import type { NoteConversationSummary, NoteTurnProblem } from "../../src/core/api";
import { conversationRows, endedSignOf } from "../../src/renderer/src/conversationRows";

const conversation = (
  id: string,
  updatedAt: string,
  over: Partial<NoteConversationSummary> = {},
): NoteConversationSummary => ({
  id,
  pairingId: "pairing",
  agent: "Claude Code",
  title: null,
  firstRequest: `First request of ${id}`,
  notes: [{ mindId: `note-${id}`, title: "", deleted: false }],
  updatedAt,
  running: false,
  ...over,
});

const mind = (id: string, title: string) => ({ id, title, autoTitle: "" });

describe("the sidebar's Conversations (#4169)", () => {
  test("are newest first by their last request, each opening its Note", () => {
    const rows = conversationRows(
      [
        conversation("a", "2026-12-01T09:00:00.000Z"),
        conversation("b", "2026-12-03T09:00:00.000Z"),
        conversation("c", "2026-12-02T09:00:00.000Z"),
      ],
      [],
      "Conversation",
    );
    expect(rows.map((row) => [row.conversation.id, row.mindId])).toEqual([
      ["b", "note-b"],
      ["c", "note-c"],
      ["a", "note-a"],
    ]);
  });

  test("are named by the name given, else the Note's title, else the first request, in any language", () => {
    const at = "2026-12-01T09:00:00.000Z";
    const rows = conversationRows(
      [
        conversation("named", at, { title: "Pricing questions" }),
        conversation("titled", at),
        conversation("untitled", at),
        conversation("zh", at, { firstRequest: "  总结一下这份合同  " }),
        conversation("empty", at, { firstRequest: "" }),
      ],
      [mind("note-named", "Q3 plan"), mind("note-titled", "季度预算"), mind("note-untitled", "")],
      "Conversation",
    );
    expect(Object.fromEntries(rows.map((row) => [row.conversation.id, row.name]))).toEqual({
      named: "Pricing questions",
      titled: "季度预算",
      untitled: "First request of untitled",
      zh: "总结一下这份合同",
      empty: "Conversation",
    });
  });

  test("belong to the last Note they touched that is still there, and a conversation with none is left out", () => {
    const at = "2026-12-01T09:00:00.000Z";
    const rows = conversationRows(
      [
        conversation("moved", at, {
          notes: [
            { mindId: "gone", title: "", deleted: true },
            { mindId: "kept", title: "", deleted: false },
          ],
        }),
        conversation("orphan", at, { notes: [{ mindId: "gone", title: "", deleted: true }] }),
      ],
      [],
      "Conversation",
    );
    expect(rows.map((row) => [row.conversation.id, row.mindId])).toEqual([["moved", "kept"]]);
  });

  test("list all 200 of a long history", () => {
    const list = Array.from({ length: 200 }, (_, index) =>
      conversation(`c${index}`, new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()),
    );
    const rows = conversationRows(list, [], "Conversation");
    expect(rows).toHaveLength(200);
    expect(rows[0]?.conversation.id).toBe("c199");
    expect(rows.at(-1)?.conversation.id).toBe("c0");
  });
});

describe("the sign of a request that ended unseen (#4603)", () => {
  const turn = (
    conversationId: string,
    state: "landed" | "stopped" | "failed",
    problem: NoteTurnProblem | null = null,
  ) => ({ conversationId, state, problem });

  // protects=a conversation whose request finished or failed while its Note wasn't in front keeps its sign, and one the User stopped has none (#4603); fails_when=a stopped request leaves a sign, a finished or failed one leaves none, or one conversation's end marks another
  test.each([
    ["finished", [turn("a", "landed")], "landed"],
    ["failed", [turn("a", "failed", "service")], "failed"],
    ["ended unsent with a reason", [turn("a", "failed", "local-mode")], "failed"],
    ["stopped by the User", [turn("a", "stopped")], null],
    ["stopped as the app closed", [turn("a", "stopped", "app-closed")], "failed"],
    ["another conversation's", [turn("b", "landed")], null],
    ["seen", [], null],
  ] as const)("a request %s", (_what, unseen, sign) => {
    expect(endedSignOf(unseen, "a")).toBe(sign);
  });
});
