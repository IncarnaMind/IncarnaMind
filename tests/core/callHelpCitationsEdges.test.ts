/**
 * Edge cases of Citations, search, coverage, live unconfirmed speech, quote retries, and follow-up
 * tool records reached through help during a live call (`core.askMeetingQuestion`).
 */
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import { type ConversationAnswer, type Core, createOllamaModels } from "../../src/core";
import { writeVtt } from "../../src/core/documents/formats/vtt";
import { FAKE_LINES } from "../../src/core/transcription/fake";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { docxOf } from "../helpers/office";
import { startOllamaServer } from "../helpers/ollama";
import { plainDeck } from "../helpers/pptx";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;
const EARLIEST = FAKE_LINES[0] as string;
const NEWEST = FAKE_LINES[5] as string;

const promptOf = (call: ModelCall) =>
  call.options.prompt
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : m.content.map((p) => ("text" in p ? p.text : "")).join(""),
    )
    .join("\n");

async function askInCall(
  core: Core,
  meetingId: string,
  text: string,
  conversationId?: string,
): Promise<ConversationAnswer> {
  const result = await core.askMeetingQuestion({
    meetingId,
    text,
    ...(conversationId && { conversationId }),
  });
  if (!result.asked) throw new Error("Not asked.");
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((m) => m.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return answer;
}

async function setUp(
  model: MockLanguageModelV4,
  files: readonly { name: string; contents: string | Uint8Array }[],
  opts: {
    kind?: "ollama" | "anthropic";
    baseUrl?: string;
    modelId?: string;
    ollamaModels?: ReturnType<typeof createOllamaModels>;
    engine?: Record<string, unknown>;
    answerPaths?: { writesThenCites?: () => boolean };
  } = {},
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, {
    model,
    engine: opts.engine,
    ...(opts.ollamaModels && { ollamaModels: opts.ollamaModels }),
    ...(opts.answerPaths && { answerPaths: opts.answerPaths }),
  });
  if (opts.kind === "anthropic") {
    const saved = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (saved.service) await core.allowDataFlow("chat", saved.service.id);
  } else {
    await core.saveChatProvider({
      kind: "ollama",
      ...(opts.baseUrl && { baseUrl: opts.baseUrl }),
      modelId: opts.modelId ?? "local-model",
    });
  }
  const paths = await Promise.all(
    files.map((file) => writeSourceFile(sources, file.name, file.contents)),
  );
  const documents = await addAndProcess(core, paths);
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  return { core, record, documents, meeting, sources };
}

describe("Call help: search, citation edges, coverage, and follow-up records", {
  timeout: 60_000,
}, () => {
  test("highlights in search, partial doc name, own-working refusal, slide speaker notes, record problems, owed figures, and calculate follow-up line", async () => {
    const searchResults: string[] = [];
    const citeResults: string[] = [];
    const seenPrompts: string[] = [];
    let turn = 0;
    let searchStep = 0;
    let stepsAfterOwedFigure = 0;
    const model = scriptedModel(
      (call) => {
        seenPrompts.push(promptOf(call));
        const searches = call.results.filter((r) => r.tool === "search_documents");
        if (searches.length > searchResults.length) {
          for (const r of searches.slice(searchResults.length)) searchResults.push(r.text);
        }
        const cites = call.results.filter((r) => r.tool === "cite");
        if (cites.length > citeResults.length) {
          for (const r of cites.slice(citeResults.length)) citeResults.push(r.text);
        }
        if (turn === 0) {
          const queries = [
            { query: "harbour tariff", document: "Harbour" },
            { query: "internal ratio" },
            { query: "board briefing" },
          ];
          if (searchStep < queries.length) {
            const input = queries[searchStep++] ?? { query: "tariff" };
            return { calls: [{ tool: "search_documents", input }] };
          }
          const all = [
            ...shownPassages(promptOf(call)),
            ...searches.flatMap((s) => shownPassages(s.text)),
          ];
          const tariff = all.find((p) => p.text.includes("Harbour tariff"));
          const working = all.find((p) => p.text.includes("Internal ratio"));
          const deck = all.find(
            (p) => p.text.includes("Board briefing") || p.text.includes("confirm quorum"),
          );
          if (cites.length === 0) {
            return {
              calls: [
                {
                  tool: "cite",
                  input: {
                    citations: [
                      // Own working file -> refused in takeQuote
                      { marker: 1, passage: working?.id, quote: "Internal ratio is 2.4." },
                      // Too-wide range -> recordProblem location advice
                      {
                        marker: 2,
                        passage: deck?.id,
                        location: "slides 1-4",
                        quote: "Slide summary not on slides",
                      },
                      // Translated quote -> recordProblem translation advice
                      { marker: 3, passage: tariff?.id, quote: "港口费用每年四百英镑。" },
                      // Short substring of speaker notes -> exercises innerMarks (NOTES_MARK) and toCitation (shown/given)
                      {
                        marker: 4,
                        passage: deck?.id,
                        location: "slide 1",
                        quote: "confirm quorum",
                      },
                    ],
                  },
                },
              ],
            };
          }
          if (!call.results.some((r) => r.tool === "calculate")) {
            return {
              calls: [
                {
                  tool: "calculate",
                  input: {
                    figures: [
                      {
                        marker: 1,
                        label: "Doubled tariff",
                        formula: "t * 2",
                        shown: "800",
                        inputs: [
                          {
                            name: "t",
                            value: 400,
                            passage: tariff?.id,
                            quote: "Harbour tariff is 400.",
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            };
          }
          return { text: "Quorum note [^4], doubled [=1]." };
        }
        // Turn 1 has no bad citations in `toFix`, so only uncalculated [=2] in `owed().figures` keeps the run open.
        if (!call.results.some((r) => r.tool === "calculate")) {
          const tSearch = call.results.find((r) => r.tool === "search_documents");
          if (!tSearch) {
            return { calls: [{ tool: "search_documents", input: { query: "Harbour tariff" } }] };
          }
          const tPassage = shownPassages(tSearch.text).find((p) =>
            p.text.includes("Harbour tariff"),
          );
          return {
            text: "Updated tariff [=1], pending [=2].",
            calls: [
              {
                tool: "calculate",
                input: {
                  figures: [
                    {
                      marker: 1,
                      label: "Tripled tariff",
                      formula: "t * 3",
                      shown: "1200",
                      inputs: [
                        {
                          name: "t",
                          value: 400,
                          passage: tPassage?.id,
                          quote: "Harbour tariff is 400.",
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          };
        }
        stepsAfterOwedFigure++;
        return { text: "Follow-up confirmed [=1]." };
      },
      {
        generate: (call) => {
          if (call.question === "figure-retry") return { text: '{"figures":[]}' };
          return { text: "{}" };
        },
      },
    );

    const deck = plainDeck([
      {
        title: "Overview",
        lines: ["Board briefing note"],
        notes: ["Speaker note: confirm quorum."],
      },
      {
        title: "Next steps",
        lines: ["Second slide details about quarterly sign-off."],
      },
      {
        title: "Appendix",
        lines: ["Third slide appendix data."],
      },
    ]);
    const { core, documents, meeting } = await setUp(
      model,
      [
        {
          name: "Harbour Tariff Schedule 2026.md",
          contents: "# Tariff\n\nHarbour tariff is 400.\n",
        },
        { name: "Own Workings.md", contents: "Internal ratio is 2.4.\n" },
        { name: "Board Deck.pptx", contents: deck },
      ],
      { kind: "anthropic", answerPaths: { writesThenCites: () => true } },
    );
    const [tariffDoc, workingDoc] = documents;
    if (!tariffDoc || !workingDoc) throw new Error("Missing documents.");
    await core.setNotCited(workingDoc.id, true);
    await core.createAnnotation({
      documentId: tariffDoc.id,
      parts: [{ unit: 1, text: "Harbour tariff is 400." }],
      colour: "yellow",
      note: "Check this rate before signing.",
    });

    const first = await askInCall(core, meeting.id, "Check the tariff, workings, and board deck.");
    turn = 1;
    await askInCall(core, meeting.id, "Anything else on that calculation?", first.conversationId);

    // Highlights appear in search result (`searchDocuments` marked branch) and speaker notes mark (`innerMarks`).
    expect(searchResults[0]).toContain("Check this rate before signing.");
    expect([...searchResults, ...seenPrompts].some((s) => s.includes("[speaker notes]"))).toBe(
      true,
    );
    // Uncalculated [=2] written beside calculate kept the run open via `owed()`.
    expect(stepsAfterOwedFigure).toBeGreaterThan(0);
    // Own-working refusal + bad location + translation refusal in `cite` result.
    expect(citeResults[0]).toContain("own working file");
    expect(citeResults[0]).toContain("give a location inside");
    expect(citeResults[0]).toContain("translation");
    // Slide speaker notes cited cleanly (`innerMarks`) and expanded to the full sentence (`toCitation`).
    const c4 = first.citations.find((c) => c.marker === 4);
    expect(c4?.check).toBe("found");
    expect(c4?.quote).toContain("Speaker note: confirm quorum.");
    expect(c4?.given).toBe("confirm quorum");
    // Follow-up turn includes `calculate: 1 figure worked out` (`toolRecord.ts :: lineOf`).
    expect(seenPrompts.at(-1)).toContain("calculate: 1 figure worked out");
    core.close();
  });

  test("coverage instructions, documentSkimBlock, and live unconfirmed speech appear in call help prompts", async () => {
    const prompts: string[] = [];
    const systems: string[] = [];
    const model = scriptedModel((call) => {
      prompts.push(promptOf(call));
      systems.push(call.system);
      return { text: "Summary noted." };
    });
    const longDoc = (name: string) =>
      Array.from(
        { length: 220 },
        (_, i) =>
          `${name} section ${i + 1}: operational port cargo movement and vessel turnaround metrics for quarter ${i + 1}.`,
      ).join("\n\n");
    const { core, record, meeting } = await setUp(
      model,
      [
        { name: "Alpha Report.md", contents: longDoc("Alpha") },
        { name: "Beta Report.md", contents: longDoc("Beta") },
        { name: "Gamma Report.md", contents: longDoc("Gamma") },
        { name: "Delta Report.md", contents: "Delta short note." },
        { name: "Epsilon Report.md", contents: "Epsilon short note." },
        { name: "Zeta Report.md", contents: "Zeta short note." },
        { name: "Eta Report.md", contents: "Eta short note." },
        { name: "Theta Report.md", contents: "Theta short note." },
        { name: "Iota Report.md", contents: "Iota short note." },
        { name: "Kappa Report.md", contents: "Kappa short note." },
        { name: "Lambda Report.md", contents: "Lambda short note." },
        { name: "Mu Report.md", contents: "Mu short note." },
        { name: "Nu Report.md", contents: "Nu short note." },
        { name: "Xi Report.md", contents: "Xi short note." },
        { name: "Omicron Report.md", contents: "Omicron short note." },
        { name: "Pi Report.md", contents: "Pi short note." },
        { name: "Rho Report.md", contents: "Rho short note." },
        { name: "Sigma Report.md", contents: "Sigma short note." },
      ],
      { engine: { live: true } },
    );
    // Emit partial unconfirmed speech before asking and wait until it arrives.
    record(3_200, ["microphone"]);
    const live = await until(
      core,
      meeting.id,
      (state) => state.lines >= 1 && state.partials.some((each) => each.text.trim() !== ""),
    );
    const partialText = live.partials.find((each) => each.text.trim() !== "")?.text.trim() ?? "";

    await askInCall(core, meeting.id, "Summarise each of the documents.");
    await askInCall(core, meeting.id, "Summarise the 2 main documents.");

    expect(prompts.some((p) => p.includes("<document-skims>"))).toBe(true);
    expect(prompts.some((p) => partialText !== "" && p.includes(partialText))).toBe(true);
    expect(systems.some((s) => s.includes("This Answer covers the"))).toBe(true);
    expect(systems.some((s) => s.includes("more come after those"))).toBe(true);
    expect(systems.some((s) => s.includes("The User asked about the main Documents"))).toBe(true);
    core.close();

    // Two Documents in scope with "each" exercises the non-capped coverageInstructions branch.
    const twoSystems: string[] = [];
    const twoModel = scriptedModel((call) => {
      twoSystems.push(call.system);
      return { text: "Both noted." };
    });
    const two = await setUp(twoModel, [
      { name: "First Note.md", contents: "First harbour schedule." },
      { name: "Second Note.md", contents: "Second harbour schedule." },
    ]);
    await askInCall(two.core, two.meeting.id, "Summarise each of the documents.");
    expect(
      twoSystems.some((s) => s.includes("The User asked about each of the 2 Documents.")),
    ).toBe(true);
    two.core.close();
  });

  test("transcript citation rejects speaker-only location, accepts cue timestamp, and logs quoteRetry and askForCitations failures", async () => {
    const citeResults: string[] = [];
    let askedTranscript = false;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const model = scriptedModel((call) => {
        if (call.question === "unmarked-quotes") {
          return { error: { status: 500, message: "Unmarked citations stream failed" } };
        }
        const cites = call.results.filter((r) => r.tool === "cite");
        if (cites.length > citeResults.length) {
          for (const r of cites.slice(citeResults.length)) citeResults.push(r.text);
        }
        const block = /<live-transcript>\n([\s\S]*?)\n<\/live-transcript>/.exec(
          promptOf(call),
        )?.[1];
        const passages = block ? shownPassages(block) : [];
        const newest = passages.find((p) => p.text.includes(NEWEST));
        const newestTime =
          newest?.text
            .slice(0, newest.text.indexOf(NEWEST))
            .match(/\d+:\d+/g)
            ?.at(-1) ?? "0:10";
        if (newest && !askedTranscript) {
          askedTranscript = true;
          return {
            calls: [
              {
                tool: "cite",
                input: {
                  citations: [
                    // Speaker name alone instead of cue timestamp -> recordProblem cueAdvice
                    { marker: 1, passage: newest.id, location: "Speaker ?", quote: NEWEST },
                    // Valid cue timestamp -> takeQuote cue matching
                    { marker: 2, passage: newest.id, quote: NEWEST },
                    // Specific cue timestamp for testing placeOf's record.time cue-restricted quotedWords check
                    { marker: 4, passage: newest.id, location: newestTime, quote: NEWEST },
                  ],
                },
              },
            ],
          };
        }
        // Unrecorded marker [^9] triggers askForCitations; quoting EARLIEST against NEWEST's cue exercises placeOf.
        return {
          text: `Confirmed [^2]. Earlier line "${EARLIEST}" [^4]. ${NEWEST} [^9].`,
        };
      });
      const { core, record, meeting } = await setUp(model, [], { kind: "anthropic" });
      record(14 * SECOND, ["microphone"]);
      await until(core, meeting.id, (t) => t.lines >= 6);

      const answer = await askInCall(core, meeting.id, "What did they say about Friday?");

      expect(citeResults[0]).toContain("a speaker name alone is not a timestamp");
      expect(answer.citations.find((c) => c.marker === 2)?.check).toBe("found");
      expect(answer.citations.find((c) => c.marker === 4)).toMatchObject({
        check: "not-found",
        checkReason: "quoted-words-not-on-pages",
      });
      expect(
        errorSpy.mock.calls.some((args) =>
          String(args[0]).includes("The Answer's Citations couldn't be asked for:"),
        ),
      ).toBe(true);
      core.close();

      // Local structured-output call Answer with an unfound quote triggers retryQuotes, which logs on failure.
      errorSpy.mockClear();
      const localModel = scriptedModel((call) => {
        if (call.question === "quote-retry") {
          return { error: { status: 500, message: "Quote retry failed" } };
        }
        if (call.question === "unmarked-quotes") {
          return { text: '{"citations":[]}' };
        }
        if (call.tools.length > 0) {
          return { error: { status: 400, message: "this model does not support tools" } };
        }
        const passages = shownPassages(`${call.system}\n${promptOf(call)}`);
        const target = passages.find((p) => p.text.includes("Friday launch"));
        if (!target)
          throw new Error(
            `Missing target passage in structured call: ${call.system.slice(0, 200)}`,
          );
        return {
          text: JSON.stringify({
            answer: "They promised a Friday launch [^1].",
            citations: [
              { marker: 1, passage: target.id, quote: "Words never written in this file" },
            ],
          }),
        };
      });
      const ollama = await startOllamaServer({
        models: [{ name: "gemma3:4b", capabilities: ["completion"] }],
        reply: () => ({ content: "" }),
      });
      const local = await setUp(
        localModel,
        [{ name: "Schedule.md", contents: "The team scheduled the Friday launch for noon.\n" }],
        {
          kind: "ollama",
          baseUrl: ollama.baseUrl,
          modelId: "gemma3:4b",
          ollamaModels: createOllamaModels(),
        },
      );

      await askInCall(local.core, local.meeting.id, "When is the Friday launch?");

      expect(
        errorSpy.mock.calls.some((args) =>
          String(args[0]).includes("The quotes couldn't be asked for again:"),
        ),
      ).toBe(true);
      local.core.close();
    } finally {
      errorSpy.mockRestore();
    }
  });

  test("innerMarks marks Word comments and takeQuote narrows multi-page transcript cues", async () => {
    const commentText = "Finance asked to lower the contingency to 8 per cent.";
    const commented = docxOf([
      { text: "Costs", heading: 1 },
      {
        text: "A contingency of 10 per cent is held.",
        comment: { text: commentText, author: "Reviewer" },
      },
    ]);
    const opener = "We open the quarterly budget review with every director present.";
    const budgetQuote = "The budget passed with two reservations.";
    const vtt = writeVtt({
      cues: [
        { startMs: 0, endMs: 12_000, text: opener, speaker: "Alex" },
        ...Array.from({ length: 79 }, (_, index) => ({
          startMs: (index + 1) * 100,
          endMs: (index + 1) * 100 + 50,
          text: "Yes.",
          speaker: "Alex",
        })),
        { startMs: 8000, endMs: 8400, text: budgetQuote, speaker: "Dana" },
      ],
      gaps: [],
    });
    const seenPassages: string[] = [];
    let searchStep = 0;
    const model = scriptedModel((call) => {
      const allText = `${call.system}\n${promptOf(call)}\n${call.results.map((r) => r.text).join("\n")}`;
      seenPassages.push(allText);
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searchStep < 2) {
        const query = searchStep++ === 0 ? "contingency Finance" : "budget passed reservations";
        return { calls: [{ tool: "search_documents", input: { query } }] };
      }
      if (!call.results.some((r) => r.tool === "cite")) {
        const passages = [
          ...shownPassages(allText),
          ...searches.flatMap((s) => shownPassages(s.text)),
        ];
        const docPassage = passages.find((p) => p.text.includes("contingency"));
        const vttPassage = passages.find((p) => p.text.includes(budgetQuote));
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  { marker: 1, passage: docPassage?.id, quote: commentText },
                  { marker: 2, passage: vttPassage?.id, location: "0:08 Dana", quote: budgetQuote },
                ],
              },
            },
          ],
        };
      }
      return { text: "Contingency was reviewed [^1] and the budget passed [^2]." };
    });
    const { core, meeting } = await setUp(model, [
      { name: "Costs.docx", contents: commented },
      { name: "Budget.vtt", contents: vtt },
    ]);

    const answer = await askInCall(
      core,
      meeting.id,
      "What did the review and budget transcript say?",
    );

    expect(seenPassages.some((text) => text.includes("[comment by Reviewer]"))).toBe(true);
    expect(answer.citations.find((c) => c.marker === 1)).toMatchObject({ check: "found" });
    expect(answer.citations.find((c) => c.marker === 2)).toMatchObject({
      check: "found",
      pageFrom: 3,
      pageTo: 3,
      location: { kind: "time", from: 8000, to: 8400, speaker: "Dana" },
    });
    core.close();
  });
});
