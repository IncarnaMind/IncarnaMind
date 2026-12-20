/**
 * The plain calculator (`createPlainCalculator`) reached through `core.checkClaim` and help during
 * a call (`askMeetingQuestion`): cell resolution and set-aside row warnings on sheets, direct
 * quotes and string values, constants, replacing an earlier marker, error reporting, call limits,
 * and rendering the calculated figure's working (`inputInWorking`).
 */
import { describe, expect, test } from "vitest";
import type { ConversationAnswer } from "../../src/core";
import { answerBlocks } from "../../src/shared/answerBlocks";
import { inputInWorking } from "../../src/shared/calculatedFigures";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { scriptedModel } from "../helpers/models";
import { sheetWithRows } from "../helpers/sheetRows";
import { transcribingCore } from "../helpers/transcription";

function loadWorkbook() {
  return sheetWithRows("Load", [
    { cells: ["Item", "Unit mass (kg)", "Quantity", "Subtotal (kg)"] },
    { cells: ["Glass beads", 0.125, 2, 0.25], struck: true },
    { cells: ["Control weights", 0.05, 3, 0.15], hidden: true },
    { cells: ["Glass beads", 0.075, 2, 0.15] },
    { cells: ["Control weights", 0.05, 2, 0.1] },
  ]);
}

describe("Calculator through checkClaim and call help", { timeout: 60_000 }, () => {
  test("checkClaim calculate resolves sheet cells, warns on struck-through/hidden rows, handles direct quotes, constants, replacements, errors, and call limit", async () => {
    const calcResults: string[] = [];
    let step = 0;
    const model = scriptedModel((call) => {
      const calcs = call.results.filter((r) => r.tool === "calculate");
      if (calcs.length > calcResults.length) {
        for (const r of calcs.slice(calcResults.length)) calcResults.push(r.text);
      }
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searches.length === 0) {
        return {
          calls: [{ tool: "search_documents", input: { query: "Glass beads Control weights" } }],
        };
      }
      const passage = shownPassages(searches[0]?.text ?? "")[0];
      const pid = passage?.id ?? "P1";
      step++;
      if (step === 1) {
        return {
          calls: [
            {
              tool: "calculate",
              input: {
                figures: [
                  {
                    marker: 1,
                    label: "Old subtotal (kg)",
                    formula: "beads + weights",
                    shown: "0.40 kg",
                    constants: ["12"],
                    inputs: [
                      {
                        name: "beads",
                        value: 0.25,
                        passage: pid,
                        quote: "Glass beads\t0.125\t2\t0.25",
                      },
                      {
                        name: "weights",
                        value: 0.15,
                        passage: pid,
                        quote: "Control weights\t0.05\t3\t0.15",
                      },
                    ],
                  },
                ],
              },
            },
          ],
        };
      }
      if (step === 2) {
        const repeat = (marker: number) => ({
          tool: "calculate",
          input: {
            figures: [
              {
                marker,
                label: "Repeat",
                formula: "b",
                shown: "0.15",
                inputs: [
                  { name: "b", value: 0.15, passage: pid, quote: "Glass beads\t0.075\t2\t0.15" },
                ],
              },
            ],
          },
        });
        return {
          calls: [
            {
              tool: "calculate",
              input: {
                figures: [
                  // Replace marker 1 with a new formula (current rows).
                  {
                    marker: 1,
                    label: "Current total (kg)",
                    formula: "beads + weights * 1",
                    shown: "0.25 kg",
                    inputs: [
                      {
                        name: "beads",
                        value: 0.15,
                        passage: pid,
                        quote: "Glass beads\t0.075\t2\t0.15",
                      },
                      {
                        name: "weights",
                        value: 0.1,
                        passage: pid,
                        quote: "Control weights\t0.05\t2\t0.1",
                      },
                    ],
                  },
                  // Unrecorded citation -> exercises work/quoteOf errors.
                  {
                    marker: 2,
                    label: "Bad",
                    formula: "a",
                    shown: "1",
                    inputs: [{ name: "a", value: 1, citation: 99 }],
                  },
                ],
              },
            },
            // 9 more calls in the same turn push total calls to 11 (> MAX_CALLS_PER_ANSWER = 10).
            ...Array.from({ length: 9 }, (_, i) => repeat(i + 3)),
          ],
        };
      }
      if (!call.results.some((r) => r.tool === "cite")) {
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [{ marker: 1, passage: pid, quote: "Glass beads\t0.075\t2\t0.15" }],
              },
            },
          ],
        };
      }
      return {
        text: JSON.stringify({
          verdict: "supported",
          says: "The current total is 0.25 kg.",
          citations: [1],
        }),
      };
    });

    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
    await addAndProcess(core, [await writeSourceFile(sources, "Load.xlsx", loadWorkbook())]);

    const result = await core.checkClaim({ claim: "The current total load is 0.25 kg." });

    expect(result.verdict).toBe("supported");
    // Step 1: cellOf found struck-through row 2 and hidden row 3; setAsideNote + setAsideRowsOf warned.
    expect(calcResults[0]).toContain("Recorded [=1] = 0.40 kg");
    expect(calcResults[0]).toContain("row 2");
    expect(calcResults[0]).toContain("row 3");
    expect(calcResults[0]).toContain("set those rows aside");
    // Step 2: replacing marker 1 warns; bad marker 2 reports problems.
    expect(calcResults[1]).toContain("It replaces the earlier [=1] = 0.40 kg");
    expect(calcResults[1]).toContain("[^99] isn't recorded");
    // Step 11 (past MAX_CALLS_PER_ANSWER): hits call cap.
    expect(calcResults.at(-1)).toContain("You have called calculate enough");
    core.close();
  });

  test("call help records a calculated figure with string values, labels, moved scales, and set-aside words", async () => {
    let searchStep = 0;
    const model = scriptedModel((call) => {
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searchStep < 2) {
        const query = searchStep++ === 0 ? "Glass beads" : "Tariff rate 31.5";
        return { calls: [{ tool: "search_documents", input: { query } }] };
      }
      const all = searches.flatMap((s) => shownPassages(s.text));
      const sheetPassage = all.find((p) => p.text.includes("Glass beads"));
      const tariffPassage = all.find((p) => p.text.includes("31.5"));
      if (!call.results.some((r) => r.tool === "calculate")) {
        return {
          calls: [
            {
              tool: "calculate",
              input: {
                figures: [
                  {
                    marker: 1,
                    label: "Current total (kg)",
                    formula: "beads + weights",
                    shown: "0.25 kg",
                    inputs: [
                      {
                        name: "beads",
                        label: "Glass beads mass",
                        value: "0.15",
                        passage: sheetPassage?.id,
                        quote: "Glass beads\t0.075\t2\t0.15",
                      },
                      {
                        name: "weights",
                        value: 0.1,
                        passage: sheetPassage?.id,
                        quote: "Control weights\t0.05\t2\t0.1",
                      },
                    ],
                  },
                  {
                    marker: 2,
                    label: "Tariff cost",
                    formula: "rate * 10",
                    shown: "$3.15",
                    inputs: [
                      {
                        name: "rate",
                        value: 0.315,
                        passage: tariffPassage?.id,
                        quote: "Tariff rate is 31.5 cents per kWh.",
                      },
                    ],
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "The current total load is [=1] and tariff cost is [=2]. Old rows [row 2, struck through] and [row 3, hidden] were excluded.",
      };
    });

    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, { model });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
    await addAndProcess(core, [
      await writeSourceFile(sources, "Load.xlsx", loadWorkbook()),
      await writeSourceFile(sources, "Tariff.md", "Tariff rate is 31.5 cents per kWh.\n"),
    ]);
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });

    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What is the current total load and tariff?",
    });
    if (!asked.asked) throw new Error("Not asked.");
    expect((await answerEnded(core, asked.answerId)).event).toBe("finished");
    const { messages } = await core.getConversation(asked.conversation.id);
    const answer = messages.find((m): m is ConversationAnswer => m.id === asked.answerId);
    if (!answer) throw new Error("No Answer.");

    expect(answer.figures).toHaveLength(2);
    const fig = answer.figures.find((f) => f.marker === 1);
    const tariffFig = answer.figures.find((f) => f.marker === 2);
    expect(fig?.shown).toBe("0.25 kg");
    expect(fig?.inputs[0]?.label).toBe("Glass beads mass");
    expect(fig?.inputs[0]?.cell).toEqual({ sheet: "Load", ref: "D4", stored: null });
    expect(tariffFig?.inputs[0]?.number.chars).toBe("31.5");
    expect(tariffFig?.inputs[0] && inputInWorking(tariffFig.inputs[0])).toBe("0.315");
    expect(answer.text).toContain("struck through in the file");
    expect(answer.text).toContain("hidden in the file");
    expect(answer.text).not.toContain("[struck through]");
    expect(JSON.stringify(answerBlocks(answer))).toContain("0.25 kg");
    core.close();
  });
});
