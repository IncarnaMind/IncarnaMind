import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { longMeetingTranscript } from "../../eval/ownAiLive/longMeetingTranscript";
import {
  groundedTemplateFacts,
  inspectTemplateNote,
  USER_HEADING,
  USER_HEADING_LINE,
  USER_INLINE_SENTENCE,
  USER_TABLE_CELL,
} from "../../eval/ownAiLive/meetingTemplates";
import { groundedFacts } from "../../eval/ownAiLive/plantedFacts";
import { MIND_CONTENT_FIELD } from "../../src/core/api";

/** A Note as the editor stores it: "## " lines are headings, "- " lines bullets, the rest paragraphs. */
function note(lines: readonly string[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  const paragraph = (text: string) => {
    const element = new Y.XmlElement("paragraph");
    element.insert(0, [new Y.XmlText(text)]);
    return element;
  };
  for (const line of lines) {
    if (line.startsWith("## ")) {
      const heading = new Y.XmlElement("heading");
      heading.setAttribute("level", "2");
      heading.insert(0, [new Y.XmlText(line.slice(3))]);
      blocks.push([heading]);
    } else if (line.startsWith("- ")) {
      const list = new Y.XmlElement("bulletList");
      const item = new Y.XmlElement("listItem");
      item.insert(0, [paragraph(line.slice(2))]);
      list.insert(0, [item]);
      blocks.push([list]);
    } else {
      blocks.push([paragraph(line)]);
    }
  }
  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return inspectTemplateNote({ state });
}

const templateFacts = (lines: readonly string[]) =>
  groundedTemplateFacts(note(lines).nonHeadingBlocks);

describe("a Meeting template Note on the conversation-files path is grounded by the facts it states (#4392)", () => {
  test.each([
    ["an empty Note", []],
    ["headings only", ["## Progress", "## Decisions", "## Blockers", "## Next steps with owners"]],
    [
      "words from no Transcript line",
      [
        "## Summary",
        "- The team discussed progress, blockers and next steps.",
        "- Everyone agreed to follow up next week.",
      ],
    ],
    [
      "only the User's own blocks",
      [`## ${USER_HEADING}`, USER_HEADING_LINE, USER_INLINE_SENTENCE, USER_TABLE_CELL],
    ],
  ])("fails %s", (_name, lines) => {
    expect(templateFacts(lines)).toBe(0);
  });

  test.each([
    [
      "one line word for word",
      [
        "- Maya will confirm the revised compliance sign-off date with the payment provider by Friday afternoon.",
      ],
      1,
    ],
    [
      "every line word for word",
      [
        "We finished the Rotterdam warehouse cold-storage retrofit on Tuesday and cut refrigeration power draw by 18 percent.",
        "Let's move the Q4 partner launch from November 10 to November 18 so QA has time to finish regression testing.",
        "The payment provider's compliance sign-off is still pending, so merchant onboarding in Germany cannot start yet.",
        "Maya will confirm the revised compliance sign-off date with the payment provider by Friday afternoon.",
        "Acme Retail told us they need guaranteed 24-hour customs clearance at Rotterdam before they will sign the renewal.",
        "We promised to send Acme Retail the updated service-level schedule by Wednesday at 5 PM.",
        "If German onboarding slips past November 25, two enterprise pilots will push out to Q1.",
        "Ben will share the updated QA checklist with the release team tomorrow morning.",
      ],
      8,
    ],
    [
      "a line word for word inside a longer paragraph",
      [
        "Update: We finished the Rotterdam warehouse cold-storage retrofit on Tuesday and cut refrigeration power draw by 18 percent. More next week.",
      ],
      1,
    ],
  ])("passes %s", (_name, lines, facts) => {
    expect(templateFacts(lines)).toBe(facts);
  });

  test.each([
    [
      "a paraphrase of all eight facts",
      [
        "## Progress",
        "- Rotterdam cold storage retrofit done Tuesday; refrigeration power down 18 percent.",
        "## Decisions",
        "- Partner launch moves from November 10 to November 18 to give QA time.",
        "## Blockers",
        "- German merchant onboarding waits on the payment provider's compliance sign-off.",
        "- Acme Retail wants guaranteed 24-hour customs clearance at Rotterdam before renewing.",
        "## Next steps with owners",
        "- Maya: confirm the new sign-off date with the provider by Friday afternoon.",
        "- We send Acme the updated service-level schedule by Wednesday 5 PM.",
        "- If onboarding slips past November 25, two enterprise pilots move to Q1.",
        "- Ben: share the updated QA checklist with the release team tomorrow morning.",
      ],
      8,
    ],
    ["18% for 18 percent", ["- Cold-storage refit at Rotterdam finished; power draw down 18%."], 1],
    [
      "a typographic apostrophe",
      ["- The payment provider’s sign-off still blocks merchant onboarding in Germany."],
      1,
    ],
    [
      "Nov 25 for November 25",
      ["- Two enterprise pilots slip to next year if German onboarding runs past Nov 25."],
      1,
    ],
    [
      "a sentence split over two bullets",
      ["- Launch: moved from Nov 10", "- to Nov 18, so QA can finish regression testing."],
      1,
    ],
    [
      "Chinese bullets",
      [
        "## 工作进展",
        "- 鹿特丹冷库改造已于周二完成，制冷能耗下降 18%。",
        "## 下一步及负责人",
        "- Maya 周五下午前与支付服务商确认新的合规审批日期。",
        "- Ben 明早把更新后的 QA 清单发给发布团队。",
      ],
      3,
    ],
    [
      "Chinese dates and times",
      [
        "- 合作伙伴发布从 11 月 10 日推迟到 11月18日，给 QA 留出回归测试时间。",
        "- 周三下午5点前把服务等级时间表发给 Acme Retail。",
      ],
      2,
    ],
    [
      "the custom template's sections in short forms",
      [
        "## Customer priorities",
        "- Acme Retail needs guaranteed 24h customs clearance in Rotterdam before renewal.",
        "## Open commitments",
        "- Updated SLA schedule to Acme by Wednesday, 5pm.",
      ],
      2,
    ],
    ["18 per cent", ["- Refrigeration power draw cut by 18 per cent after the retrofit."], 1],
    [
      "notes below the User's own blocks",
      [`## ${USER_HEADING}`, USER_HEADING_LINE, "## Decisions", "- Launch moves to November 18."],
      1,
    ],
  ])("passes %s", (_name, lines, facts) => {
    expect(templateFacts(lines)).toBe(facts);
  });

  test("a long meeting's Note naming its three planted facts carries all three", () => {
    const blocks = note([
      "## Decisions",
      "- Porto warehouse opening moves to 9 March after the fire inspection was rebooked.",
      "- Aisha sends the revised vendor contract to all three carriers by 22 April.",
      "- Gdańsk pilot dropped; its €140,000 goes to the Leeds expansion.",
    ]).nonHeadingBlocks;
    expect(groundedFacts(blocks, longMeetingTranscript(10).facts)).toEqual([0, 1, 2]);
  });
});
