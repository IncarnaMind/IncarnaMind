import { getSchema } from "@tiptap/core";
import { updateYFragment } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { CALL_IDS, type CallId, readCall } from "../../eval/ownAiLive/meetingTasks/call";
import { noteEntries } from "../../eval/ownAiLive/meetingTasks/noteEntries";
import {
  isWhole,
  renderScores,
  scoreNote,
  taskShape,
} from "../../eval/ownAiLive/meetingTasks/score";
import { TRUTH } from "../../eval/ownAiLive/meetingTasks/truth";
import { markdownToBlocks } from "../../src/core/answers/markdown";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";

const TRANSCRIPT = "transcript-1";

function scored(call: CallId, markdown: string, quoted?: { words: string; quote: string }) {
  const doc = new Y.Doc();
  const content = markdownToBlocks(markdown);
  if (quoted) {
    const cite = (nodes: typeof content): void => {
      for (const node of nodes) {
        const children = node.content ?? [];
        if (children.some((each) => each.type === "text" && each.text?.includes(quoted.words))) {
          children.push({
            type: "citation",
            attrs: { documentId: TRANSCRIPT, quote: quoted.quote },
          });
        }
        cite(children);
      }
    };
    cite(content);
  }
  updateYFragment(
    doc,
    doc.getXmlFragment(MIND_CONTENT_FIELD),
    getSchema(noteExtensions()).nodeFromJSON({ type: "doc", content }),
    { mapping: new Map(), isOMark: new Map() },
  );
  // A Thursday.
  const heldOn = "2026-12-24";
  const entries = noteEntries({ state: Y.encodeStateAsUpdate(doc) }, TRANSCRIPT);
  return scoreNote({ call, heldOn, seconds: 60, entries });
}

const byId = (score: ReturnType<typeof scoreNote>, id: string) => {
  const found = score.must.find((each) => each.item.id === id);
  if (!found) throw new Error(`No ${id}.`);
  return found;
};

describe("the four calls (#3602)", () => {
  test.each(CALL_IDS)("%s is 35 to 50 minutes, with every item of its truth in it", (id) => {
    const call = readCall(id);
    expect(call.minutes).toBeGreaterThanOrEqual(35);
    expect(call.minutes).toBeLessThanOrEqual(50);
    const marks = call.lines.flatMap((line) => (line.mark ? [line.mark] : []));
    expect(new Set(marks).size).toBe(marks.length);
    expect(new Set(TRUTH[id].items.flatMap((item) => item.marks))).toEqual(new Set(marks));
    const kinds = TRUTH[id].items.map((item) => item.kind);
    expect(kinds.filter((kind) => kind === "task" || kind === "decision")).toHaveLength(12);
    expect(kinds.filter((kind) => kind === "changed" || kind === "cancelled")).toHaveLength(3);
    expect(kinds.filter((kind) => kind === "no-task")).toHaveLength(5);
    const at = (mark: string) => call.lines.find((line) => line.mark === mark)?.startMs ?? -1;
    expect(at("t1")).toBeLessThan(2 * 60_000);
    expect(at("t12")).toBeGreaterThan((call.minutes - 2) * 60_000);
    for (const mark of ["c1", "c2", "c3"]) {
      expect(at(`${mark}x`) - at(mark)).toBeGreaterThan(5 * 60_000);
    }
  });
});

const EN_WHOLE = `## Summary
The showroom move is under five weeks away.

## Decisions
- The main display gets an oak worktop rather than walnut.
- The opening evening is capped at £6,000 all in, flowers included.
- The coffee van is dropped, as the ground-floor kitchen can be used.

## Action items
| Task | Owner | When |
| --- | --- | --- |
| Put the recording of last week's supplier call in the shared folder | Marcus | Tonight |
| Send the rota for moving week to everyone | Hannah | Friday |
| Book the goods lift for the whole day of the 11th | Owen | — |
| Count the crates needed and tell Hannah | Each department | Thursday |
| Order the crates from the hire company | Hannah | Monday |
| Send Joel the shot list | Priya | Tue |
| Book the studio | Priya | 3 March |
| Move the main phone number to the new line | Marcus | March 10 |
| Draft the customer letter and get it to Priya | Helen | 30 December |
| Check that the fire certificate covers the mezzanine | Owen | Before 6 March |
| Walk the builders round | Owen | Wednesday (moved from Monday) |
| New floor plan | Hannah (taken over from Marcus) | |
`;

const ZH_WHOLE = `## 决定
- 先装中央仓库，再装门店；仓库 1 月 21 日安装。
- 报警温度统一定为零下 15 度。

## 待办事项
- [ ] 我今天下班前发上个月试用的温度报告。
- [ ] 韩经理周四前发来四家门店的平面图。
- [ ] 韩经理周五晨会告诉四位店长安装时要停电半小时。
- [ ] 各门店 1月10日前自己贴好冰柜编号。
- [ ] 我周三发探头报价。
- [ ] 我 1月20日前发维保合同草稿。
- [ ] 韩经理周一开好仓库无线网账号并发给我。
- [ ] 我一月十五号带标准温度计去仓库校准手持温度计。
- [ ] 韩经理下周二前给出接报警电话的两人名单。
- [ ] 我今晚发老板的登录账号和下载链接。
- [ ] 我 1月12日上午去仓库现场查看。
- [ ] 韩经理写给店长的使用说明。
`;

describe("a finished note against the truth (#3602)", () => {
  test.each([
    ["en-weekly", EN_WHOLE],
    ["zh-customer", ZH_WHOLE],
  ] as const)("a whole note of %s has everything right and nothing too much", (id, markdown) => {
    const score = scored(id, markdown);
    expect(score.must.filter((each) => !isWhole(each))).toEqual([]);
    expect(score.falseTasks).toEqual([]);
    expect(score.unmatched).toEqual([]);
    expect(score.hasTaskList).toBe(true);
  });

  test("missing, wrong, stale and invented are each told apart", () => {
    const score = scored(
      "en-weekly",
      `## Next steps
- Owen will send the rota for moving week by Friday.
- Speaker 1 books the goods lift for the 12th.
- Owen walks the builders round on Monday.
- Priya gets quotes for a coffee van.
- Helen finds out whether the sign needs a permit.
- Marcus buys new chairs for the office.
- Hannah sends the files to the printer.
`,
    );
    expect(byId(score, "t1").entry).toBeNull();
    expect(byId(score, "t2")).toMatchObject({ who: "wrong", day: "right" });
    expect(byId(score, "t3")).toMatchObject({ who: "label", day: "wrong" });
    expect(byId(score, "c1").stale).toContain("on Monday");
    expect(score.falseTasks.map((each) => each.item.id)).toEqual(["c3", "n5"]);
    expect(score.unmatched).toEqual(["Marcus buys new chairs for the office."]);
    expect(renderScores([score])).toContain("| **missing** | 0:21 |");
  });

  test("a figure somebody gave about the account is not the article given to them", () => {
    const figure =
      "公众号关注三万一千多人，上个月涨了八百（小唐）。涨得多是因为写店里老台灯的那篇文章转发很多。";
    const told = scored("zh-weekly", `## 宣传\n- ${figure}\n\n## 待办\n- 周哲：写公众号预告文章。`);
    expect(byId(told, "c2")).toMatchObject({ who: "right", listed: true, stale: null });
    expect(byId(scored("zh-weekly", `## 宣传\n- ${figure}`), "c2").entry).toBeNull();
    const old = scored("zh-weekly", "## 待办\n- 小唐：写公众号预告文章。");
    expect(byId(old, "c2").stale).toContain("小唐");
  });

  test("a task told in prose is there, under no list; its owner may be the item above it", () => {
    const score = scored(
      "en-weekly",
      `## The building
Owen books the goods lift for the 11th. The floor is down.

## Who does what
- **Hannah**
  - Sends the rota by Friday
`,
    );
    expect(byId(score, "t3")).toMatchObject({ who: "right", day: "right", listed: false });
    expect(byId(score, "t2")).toMatchObject({ who: "right", day: "right", listed: true });
  });

  test("the name before the colon is who does it, whoever else the words name", () => {
    const score = scored(
      "en-customer",
      `## Action items
- Me: send Grace the uptime report for last month today.
- Grace: choose two people from the front desk for the training and tell me by Tuesday.

## Decisions
- Ashby training moves from the 21st to the 22nd.
`,
    );
    expect(byId(score, "t1")).toMatchObject({ who: "right", day: "right" });
    expect(byId(score, "t11")).toMatchObject({ who: "right", day: "right" });
    expect(byId(score, "c1")).toMatchObject({ who: "none", day: "right", stale: null });
  });

  test("a name alone above a list says whose tasks those are, and the shape of the lists is told", () => {
    const grouped = scored(
      "en-customer",
      `## Action items
Me

- Send Grace last month's uptime report: today.
- Send a quote for the two extra licences by Wednesday.

**Daniel**

- Send me the list of everyone who has left by Thursday.

Each branch (Grace agreed)

- Check its own opening hours in the system by 15 January.
`,
    );
    for (const id of ["t1", "t2", "t4", "t5"]) {
      expect(byId(grouped, id)).toMatchObject({ who: "right", day: "right", listed: true });
    }
    expect(taskShape(grouped.note.entries)).toBe("bullets, in 3 groups");
    const table = "## 待办\n| 事项 | 负责人 |\n| --- | --- |\n| 写公众号预告文章 | 周哲 |";
    expect(taskShape(scored("zh-weekly", table).note.entries)).toBe("table");
    expect(taskShape(scored("zh-weekly", "## 待办\n- [x] 周哲：写预告").note.entries)).toBe(
      "checklist",
    );
    expect(taskShape(scored("zh-weekly", "## 概要\n周哲写预告。").note.entries)).toBe("no list");
  });

  test("the wrong person with the wrong day is another task, shown beside the missing one", () => {
    const score = scored(
      "en-customer",
      "## Actions\n- Me: check the opening hours with Millbrook by Tuesday.",
    );
    expect(byId(score, "t4")).toMatchObject({ entry: null, near: expect.stringMatching(/^Me/) });
    expect(renderScores([score])).toContain("NOT THIS: Me: check the opening hours");
  });

  test("of several tasks in one item each has its own day", () => {
    const score = scored(
      "en-weekly",
      "## Actions\n- Owen: book the goods lift for the 6th; check the fire certificate before the 11th.",
    );
    expect(byId(score, "t3")).toMatchObject({ who: "right", day: "wrong" });
    expect(byId(score, "t12")).toMatchObject({ who: "right", day: "wrong" });
  });

  test("a question told as open is no false task; one task listed two times is said", () => {
    const score = scored(
      "en-weekly",
      `## Actions
- Unassigned: the sign permit question.
- Hannah: send the rota by Friday.
- Hannah sends everyone the rota.
`,
    );
    expect(score.falseTasks).toEqual([]);
    expect(score.twice.map(({ item, entries }) => [item.id, entries.length])).toEqual([["t2", 2]]);
  });

  test("a Citation counts where the task is said, not elsewhere", () => {
    const note = "## Action items\n- Hannah sends the rota by Friday.";
    const cited = (quote: string) =>
      byId(scored("en-weekly", note, { words: "rota", quote }), "t2").cited;
    expect(cited("By Friday, yes.")).toBe(true);
    expect(cited("Does the rota have weekends in it?")).toBe(false);
    expect(byId(scored("en-weekly", note), "t2").cited).toBeNull();
  });
});
