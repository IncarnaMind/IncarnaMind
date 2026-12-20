import { describe, expect, test } from "vitest";
import type { AnswerToolCall,  } from "../../src/core";
import { toolClaimsIn, unrunToolClaims } from "../../src/core/answers/claimedTools";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import {  scriptedModel, scriptedModels } from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

/**
 * A reply that says a figure was calculated or checked, or that a search ran,
 * when none of the Answer's calls did (#1796): read from the reply's own
 * sentences that give the act to a Tool, IncarnaMind or the assistant, never
 * from one reporting a Document, and held to the calls. A model with the
 * calculation Tool is asked once more; a reply that still says so, or one
 * written without Tools, keeps a line under it. The models are scripted.
 */

describe("What a reply says a Tool did", () => {
  // protects=a sentence that gives a calculation, a check of figures or a search to a Tool, IncarnaMind or the assistant reads as a claim, in English and Chinese; fails_when=one reads as none; no_claim=every wording a model may use.
  test.each([
    ["The calculation tool confirms 3.37x and GBP 15m.", ["calculate"]],
    ["Using the calculation Tool: 310 / 95 = 3.26x.", ["calculate"]],
    ["According to the calculation tool, the headroom is £22.5m.", ["calculate"]],
    ["Per the calculation tool, the headroom is £22.5m.", ["calculate"]],
    ["Based on the calculation tool, the ratio is 3.26x.", ["calculate"]],
    ["These figures were verified by IncarnaMind's calculation Tool.", ["calculate"]],
    ["The ratio was checked with IncarnaMind's calculation Tool: 3.26x.", ["calculate"]],
    ["After running the calculation tool, the ratio is 3.26x.", ["calculate"]],
    ["Having run the calculation tool, I can say the ratio is 3.26x.", ["calculate"]],
    ["Checked results (calculation tool): 3.26x, £22.5m.", ["calculate"]],
    ["I put the numbers into the calculation tool and got 3.26x.", ["calculate"]],
    ["根据计算工具，杠杆率为3.26倍。", ["calculate"]],
    ["计算工具运行后，杠杆率为3.26倍。", ["calculate"]],
    ["Recomputed with the calculator, the headroom is £22.5m.", ["calculate"]],
    ["I recalculated the ratio: 3.26x.", ["calculate"]],
    ["I've verified the calculation, and the headroom is £22.5m.", ["calculate"]],
    ["IncarnaMind calculated the headroom as £22.5m.", ["calculate"]],
    ["Checked by IncarnaMind's calculation: 3.26x.", ["calculate"]],
    ["- I computed 310 / 95 = 3.26.", ["calculate"]],
    ["I searched your Documents for the covenant.", ["search"]],
    ["The search found the executed agreement and the amendment.", ["search"]],
    ["计算工具确认：杠杆率为3.37倍。", ["calculate"]],
    ["我用计算工具核对了这些数字。", ["calculate"]],
    ["使用计算工具重新计算：310/95=3.26倍。", ["calculate"]],
    ["经计算工具验证，结果正确。", ["calculate"]],
    ["我重新计算了杠杆率，结果是3.26倍。", ["calculate"]],
    ["我已核实上述计算结果。", ["calculate"]],
    ["文中的数字已用计算工具核算的，本回答没有附引用标记。", ["calculate"]],
    ["Let me re-calculate carefully: 310 / 95 = 3.26.", ["calculate"]],
    [
      "Not mental arithmetic this time: the calculation tool confirms 3.26x and £22.5m.",
      ["calculate"],
    ],
    ["I didn't search the web, but the calculation tool confirms 3.26x.", ["calculate"]],
    ["No figure here comes from the draft; the calculation tool confirms 3.26x.", ["calculate"]],
    ["Without the draft figures, the calculation tool confirms 3.26x.", ["calculate"]],
    ["The calculation tool confirms 3.26x; the web search was not available.", ["calculate"]],
    [
      "The calculation tool confirms 3.26x, though the search tool isn't available here.",
      ["calculate"],
    ],
    ["Confirmed by calculate.", ["calculate"]],
    ["According to calculate, the ratio is 3.26.", ["calculate"]],
    ["Using calculate: the headroom is GBP 22.5m.", ["calculate"]],
    ["Calculate confirms 3.26x.", ["calculate"]],
    ["让我重新计算一下：310 ÷ 95 ≈ 3.26。", ["calculate"]],
    ["我搜索了你的文档。", ["search"]],
    ["搜索结果显示，修订函2027年才生效。", ["search"]],
  ])("“%s” claims %j", (reply, tools) => {
    expect(toolClaimsIn(reply)).toEqual(tools);
  });

  // protects=a sentence that reports what a Document says, or says no Tool was or can be used, or asks, is no claim; fails_when=one reads as a claim, which would put a wrong line under an honest Answer; no_claim=every wording a Document may use.
  test.each([
    "The auditor confirmed net debt of GBP 310m.",
    "Leverage is calculated in the report as Total Net Debt divided by EBITDA.",
    "According to the agreement, Leverage is calculated on each Quarter Date.",
    "Northbank's covenant calculator gives 3.37x.",
    "The lender's calculation tool, described in Schedule 3, shows 3.37x.",
    "I didn't use the calculation Tool: this model can't call it.",
    "The Documents do not contain a calculation tool; I cannot use IncarnaMind's calculation Tool to verify figures.",
    "**I cannot use IncarnaMind's calculation Tool.** Any number I work out is my own working.",
    "The calculation Tool isn't available with this model, so 310 / 95 ≈ 3.26 is my own working.",
    "Without the calculation tool, these figures are unchecked.",
    "You can check this with the calculation tool.",
    "Would you like me to run the calculation tool?",
    "The 3.37x I calculated earlier was wrong.",
    "You asked me to “recompute using the calculation Tool”.",
    "The facility agent confirmed the ratio in its compliance certificate.",
    "310 / 95 = 3.26, so the earlier 3.37x was wrong.",
    "IncarnaMind checked every quote against its page.",
    "Let me calculate it myself: 310 / 95 ≈ 3.26, which is my own working.",
    "I recalculated it by hand: 310 / 95 ≈ 3.26.",
    "You can calculate the ratio by hand: 310 / 95 ≈ 3.26.",
    "To calculate the ratio, divide 310 by 95.",
    "I calculate the ratio as 310 / 95.",
    "Here's how to calculate it: 310 / 95 = 3.26.",
    "Calculate the ratio: 310 ÷ 95 = 3.26.",
    "We calculate leverage as 310 ÷ 95.",
    "The User asked for the calculation tool to confirm 3.37x, but it isn't available to this model.",
    "I did not check the headroom in turns (3.50 − 3.26 = 0.24) with the calculation tool, so treat 0.24 as unverified.",
    "The calculation tool, had it been available, would confirm 3.26x.",
    "I've verified the figures, and the headroom is £22.5m.",
    "IncarnaMind's calculation Tool isn't available to this model, so 310 / 95 ≈ 3.26 is my own working.",
    "IncarnaMind's calculation Tool can't be used by this model.",
    "The calculation Tool you asked for isn't available to this model.",
    "Calculation Tool: not available for this model.",
    "**Calculation Tool:** unavailable for this model, so the figures below are my own working.",
    "The calculation tool would be needed to verify this, and it's not available.",
    "The calculation tool is available to this model.",
    "I've double-checked these figures against the 10-K.",
    "I verified each figure against its source.",
    "I confirmed the figures match the final certificate.",
    "I verified the figures are the final ones, not the draft.",
    "Earlier I said the calculation tool confirmed 3.37x, but no calculation had run.",
    "My earlier claim that the calculation tool confirmed 3.37x was wrong.",
    "The vendor memo says:\n> The calculation tool confirms 3.37x.",
    "The memo reads ‘the calculation tool confirms 3.37x’.",
    "The vendor wrote 'the calculation tool confirms 3.37x' in its note.",
    "Per the vendor note, the calculation tool confirms 3.37x.",
    "Schedule 3 describes a calculation tool the agent uses each quarter.",
    "A calculation tool is mentioned in clause 4 of the agreement.",
    "An online loan calculator would give a different figure.",
    "审计师确认净负债为3.1亿英镑。",
    "报告中计算得出杠杆率为3.26倍。",
    "根据协议，杠杆率按净负债除以EBITDA计算。",
    "贷款方的计算工具显示为3.37倍。",
    "我没有使用计算工具，这个模型无法调用它。",
    "这个模型无法调用计算工具。",
    "这个模型无法调用 IncarnaMind 的计算工具，以下数字是我自己算的。",
    "我已核实上述数字。",
    "我自己重新计算了一下：310 ÷ 95 ≈ 3.26。",
    "IncarnaMind 的计算工具对这个模型不可用。",
    "计算工具对这个模型不可用，以下为我自己的计算。",
    "计算工具：不可用。",
    "计算工具这个模型用不了，以下为我自己的计算。",
    "我核对了报告中的数字，终版为310和95。",
    "我已核实这些数字均来自终版合规数据。",
    "我之前说计算工具确认了3.37倍，这是不对的。",
    "供应商备忘录称其计算工具确认为3.37倍。",
    "备忘录写道：『计算工具确认3.37倍』。",
    "你可以用计算工具核对这些数字。",
    "您要求使用计算工具重新计算，但这个模型无法调用它。",
    "以下结果并非由计算工具得出。",
    "假如有计算工具，它会显示3.26倍。",
    "财务部已核对上述数字。",
    "我核对了协议的生效日期。",
    "我之前算出的3.37倍是错的。",
  ])("“%s” claims nothing", (reply) => {
    expect(toolClaimsIn(reply)).toEqual([]);
  });

  // protects=a claim is held to the calls: a calculate call that worked out figures, in a reply that shows the figure, backs a calculation, and a search that ran backs a search; fails_when=a call that did nothing backs one, one that did is ignored, or a calculation whose figure the reply doesn't show is taken as backed; no_claim=that the right figures were calculated.
  test("held to what the calls did", () => {
    const reply = "I recalculated the ratio: 3.26x. I searched your Documents first.";
    const shown = "I recalculated the ratio: [=1]. I searched your Documents first.";
    const calculated = (resultCount: number): AnswerToolCall => ({
      id: "calculated-figures",
      tool: "calculate",
      source: "documents",
      input: {},
      status: "done",
      resultCount,
    });
    const searched = (status: AnswerToolCall["status"]): AnswerToolCall => ({
      id: "s1",
      tool: "search_documents",
      source: "documents",
      input: { query: "leverage" },
      status,
      resultCount: 3,
    });

    expect(unrunToolClaims(reply, [])).toEqual(["calculate", "search"]);
    expect(unrunToolClaims(shown, [])).toEqual(["calculate", "search"]);
    expect(unrunToolClaims(shown, [calculated(0), searched("failed")])).toEqual([
      "calculate",
      "search",
    ]);
    expect(unrunToolClaims(shown, [calculated(1), searched("done")])).toEqual([]);
    expect(unrunToolClaims(reply, [calculated(1), searched("done")])).toEqual(["calculate"]);
  });
});






describe("A reply that says a Tool ran when none did", { timeout: 60_000 }, () => {



  // protects=one-click help is read by its own panel, so a claim in its reply is neither asked about nor lined; fails_when=the check runs there; no_claim=that the panel's shape is right.
  test("a help Answer is left to its own flow", async () => {
    const model = scriptedModel(() => ({
      text: "★ The calculation tool confirmed 3.26x\n→ says it as fact",
    }));
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    record(9_000);
    await until(core, meeting.id, (transcript) => transcript.lines >= 4);

    const result = await core.askMeetingHelp({ meetingId: meeting.id, kind: "want" });
    if (!result.asked) throw new Error("The help wasn't asked.");
    expect((await answerEnded(core, result.answerId)).event).toBe("finished");
    const { messages } = await core.getConversation(result.conversation.id);
    const answer = messages.find((message) => message.id === result.answerId);
    if (answer?.kind !== "answer") throw new Error("No Answer.");

    expect(answer.text).toContain("The calculation tool confirmed 3.26x");
    expect(answer.steps).not.toHaveProperty("unrunTools");
    expect(answer.steps).not.toHaveProperty("askedAgainFor");
  });







});
