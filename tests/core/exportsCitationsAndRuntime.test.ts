/**
 * Code host startup (`main/runCode/host.ts` `start`), line-based `unitLocation`
 * (`shared/locations.ts`), source-pack `quoteBoxes` and `sameLine` (`shared/citedPage.ts`),
 * slide `coversLocation` / `dedupeCoveredCitations` (`shared/citationStop.ts`),
 * `projectedContent` hard-break and calculated-figure atoms (`shared/inlineText.ts`), and
 * `createMeters` interval lifecycle (`main/programMeter.ts`).
 */
import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { CapturePage, Executor } from "../../src/core";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createMeters } from "../../src/main/programMeter";
import { createCodeHost } from "../../src/main/runCode/host";
import { answerBlocks, withAnswerChecks } from "../../src/shared/answerBlocks";
import { projectedContent } from "../../src/shared/inlineText";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { answerEnded, shownPassages } from "../helpers/citations";
import { PNG, savedPage } from "../helpers/citedPages";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { scriptedModel } from "../helpers/models";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";
import { fakePrinter } from "../helpers/printer";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES, until } from "../helpers/transcription";

describe("codeHost startup and programMeter timer lifecycle", () => {
  test("starts createCodeHost with an OS executor, reports getPythonRuntime and registers python-runtime traffic", async () => {
    const stubExecutor: Executor = {
      level: "os",
      run: async () => {
        throw new Error("not expected to run");
      },
    };
    const core = startCore(await createTempDataFolder(), {
      executor: stubExecutor,
      codeRuntime: createCodeHost({
        python: {
          file: "python-runtime-darwin-arm64.tar.zst",
          python: "3.14.10",
          platform: "darwin-arm64",
          url: "https://github.com/IncarnaMind/IncarnaMind/releases/download/v0.1.0/python-runtime-darwin-arm64.tar.zst",
          sha256: "a".repeat(64),
          size: 1024,
          packages: {},
        },
        font: null,
        appVersion: "1.0.0-test",
      }),
    });
    onTestFinished(() => core.close());

    const status = await core.getPythonRuntime();
    expect(status).not.toBeNull();
    expect(status?.state).toBe("not-downloaded");
    const traffic = await core.listNetworkTraffic();
    expect(traffic.some((each) => each.id === "python-runtime")).toBe(true);
  });

  test("starts and clears the polling interval in createMeters when a process is watched and unwatched", async () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    try {
      const dir = await createTempDataFolder();
      const meters = createMeters();
      const meter = meters.meter(async () => []);
      const beforeSet = setSpy.mock.calls.length;
      const beforeClear = clearSpy.mock.calls.length;
      const stop = meter.watch(
        process.pid,
        dir,
        () => undefined,
        () => undefined,
      );
      expect(setSpy.mock.calls.length).toBeGreaterThan(beforeSet);
      stop();
      expect(clearSpy.mock.calls.length).toBeGreaterThan(beforeClear);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });
});

describe("plain-text line locations, slide citation deduplication and projectedContent", () => {
  test("resolves line locations and unit marks on plain-text Documents through core.checkClaim (unitLocation lines)", async () => {
    const quote = "Peak output reached 840 megawatts on Tuesday.";
    const seenPassages: string[] = [];
    const model = scriptedModel((call) => {
      const promptPassages = shownPassages(call.prompt);
      const resultPassages = call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((each) => shownPassages(each.text));
      const allPassages = [...promptPassages, ...resultPassages];
      for (const each of allPassages) seenPassages.push(each.text);
      if (allPassages.length === 0) {
        return { calls: [{ tool: "search_documents", input: { query: "Peak output 840" } }] };
      }
      if (!call.results.some((result) => result.tool === "cite")) {
        const passage = allPassages[0];
        if (passage) {
          return {
            calls: [
              { tool: "cite", input: { citations: [{ marker: 1, passage: passage.id, quote }] } },
            ],
          };
        }
      }
      return {
        text: "Verdict: supported\nExplanation: Confirmed.\nEvidence: [1]",
      };
    });
    const core = startCore(await createTempDataFolder(), { createChatModel: () => model });
    onTestFinished(() => core.close());
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
    const sources = await createSourceFolder();
    const prefixLines = Array.from({ length: 50 }, (_, index) => `L${index + 1}`).join("\n");
    await addAndProcess(core, [
      await writeSourceFile(sources, "Grid.txt", `${prefixLines}\n${quote}\nEnd of log\n`),
    ]);

    const result = await core.checkClaim({ claim: quote });
    expect(result.verdict).toBe("supported");
    expect(result.evidence?.location).toEqual({ kind: "lines", from: 51, to: 51 });
    expect(seenPassages.some((text) => text.includes("[lines 51–52]"))).toBe(true);
  });

  test("dedupes overlapping slide citations and projects hard breaks and calculated figures in answerBlocks", async () => {
    const deck = pptxOf({
      slides: [
        {
          shapes: sp({
            id: 2,
            name: "Body",
            spPr: xfrm(457200, 457200, 5000000, 2000000),
            body: txBody(para("Slide one revenue reached 500 million.")),
          }),
        },
      ],
    });
    const quote = "Slide one revenue reached 500 million.";
    const clock = manualClock("2026-11-10T10:00:00.000Z");
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const engine = inProcessTranscriber({
      lines: ["What did slide one say?"],
      theirLines: ["Five hundred million."],
    });
    const model = scriptedModel((call) => {
      const promptPassages = shownPassages(call.prompt).filter((each) =>
        each.text.includes("500 million"),
      );
      const resultPassages = call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((each) => shownPassages(each.text))
        .filter((each) => each.text.includes("500 million"));
      const deckPassages = [...promptPassages, ...resultPassages];
      if (deckPassages.length === 0 && !call.results.some((r) => r.tool === "search_documents")) {
        return { calls: [{ tool: "search_documents", input: { query: "Slide one revenue" } }] };
      }
      if (!call.results.some((result) => result.tool === "cite")) {
        const passage = deckPassages[0];
        if (!passage) {
          throw new Error(
            `Deck passage not found. promptPassages=${JSON.stringify(shownPassages(call.prompt))} results=${JSON.stringify(call.results)}`,
          );
        }
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  { marker: 1, passage: passage.id, quote },
                  { marker: 2, passage: passage.id, quote: "revenue reached 500 million" },
                ],
              },
            },
          ],
        };
      }
      if (!call.results.some((result) => result.tool === "calculate")) {
        return {
          calls: [
            {
              tool: "calculate",
              input: {
                figures: [
                  {
                    marker: 1,
                    label: "Doubled revenue",
                    formula: "rev * 2",
                    shown: "1,000 million",
                    inputs: [{ name: "rev", value: 500_000_000, citation: 1 }],
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "First line holds the full slide revenue [^1]  \nRevenue was [=1] [^1]\n\nSlide one summary [^1][^2].",
      };
    });

    const core = startCore(await createTempDataFolder(), {
      now: clock.now,
      createChatModel: () => model,
      audioCapture: capture,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
    });
    onTestFinished(() => core.close());
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "Deck.pptx", deck)]);
    if (!doc) throw new Error("Deck was not added.");
    const folder = await core.createLibraryGroup({ name: "Slides", description: "Slide decks" });
    await core.assignDocumentGroup(doc.id, folder.id);

    const meeting = await core.createMeeting();
    await core.moveToFolder({ mindIds: [meeting.mindId], folderId: folder.id });
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    for (let t = 0; t < 3000; t += 500) {
      clock.advance(500);
      capture.push("microphone", 500, t < 2000);
      capture.push("system", 500, false);
    }
    await until(core, meeting.id, (transcript) => transcript.lines >= 1);

    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What did slide one say?",
    });
    if (!asked.asked) throw new Error("Call help question was not asked.");
    const ended = await answerEnded(core, asked.answerId);
    expect(ended).toMatchObject({ event: "finished" });

    const conv = await core.getConversation(asked.conversation.id);
    const answer = conv.messages.find((each) => each.id === asked.answerId);
    if (answer?.kind !== "answer") throw new Error("No Answer found.");
    expect(answer.citations.length).toBeGreaterThanOrEqual(2);
    expect(answer.figures).toHaveLength(1);

    // Converting the call help Answer to Note blocks invokes dedupeCoveredCitations + coversLocation("slide"),
    // and withAnswerChecks invokes projectedContent (handling hardBreak and calculatedFigure atoms).
    const judgedAnswer = {
      ...answer,
      citations: answer.citations.map((each) => ({
        ...each,
        check: "found" as const,
        judgedAt: "2026-11-10T10:00:00.000Z",
      })),
    };
    const blocks = withAnswerChecks(answerBlocks(judgedAnswer), judgedAnswer, null);
    const secondParaCitations: unknown[] = [];
    const claimMarks: Record<string, unknown>[] = [];
    const walk = (
      nodes: readonly {
        type?: string;
        marks?: { type?: string; attrs?: Record<string, unknown> }[];
        content?: unknown[];
      }[],
      collectCitations?: unknown[],
    ) => {
      for (const node of nodes) {
        if (node.type === "citation" && collectCitations) collectCitations.push(node);
        for (const mark of node.marks ?? []) {
          if (mark.type === "claimCheck" && mark.attrs) claimMarks.push(mark.attrs);
        }
        if (Array.isArray(node.content)) {
          walk(
            node.content as {
              type?: string;
              marks?: { type?: string; attrs?: Record<string, unknown> }[];
              content?: unknown[];
            }[],
            collectCitations,
          );
        }
      }
    };
    walk(blocks);
    if (blocks[1]) walk([blocks[1]], secondParaCitations);
    // In paragraph 2, citation 2 ("revenue reached 500 million") is covered by citation 1 on the same slide, so deduped to 1
    // and carriedChecks matches the deduped citation identity via dedupeCoveredCitations.
    expect(secondParaCitations).toHaveLength(1);
    expect(claimMarks.map((attrs) => attrs.text)).toContainEqual(
      expect.stringContaining("Slide one summary"),
    );
    // hardBreak splits "First line holds the full slide revenue" from "Revenue was 1,000 million",
    // and projectedContent reads the calculatedFigure's shown value ("1,000 million") on line 2.
    expect(
      claimMarks.some((attrs) => attrs.text === "First line holds the full slide revenue"),
    ).toBe(true);
    expect(projectedContent(blocks[0]?.content ?? []).projection.text).toContain(
      "Revenue was 1,000 million",
    );
  });
});

describe("source pack quoteBoxes and sameLine", () => {
  test("merges adjacent words on the same line and matches lost ligatures in source-pack export", async () => {
    const { printed, printer } = fakePrinter();
    const quote = "difficult fiscal figure";
    const capturePage: CapturePage = async () => ({
      data: PNG,
      type: "image/png",
      width: 800,
      height: 600,
      // Two separate pieces on the SAME y line, and a lost ligature ("dificult" instead of "difficult").
      text: [
        { text: "dificult ", breakAfter: false, box: { x: 40, y: 80, width: 90, height: 20 } },
        { text: "fiscal figure", breakAfter: true, box: { x: 130, y: 80, width: 130, height: 20 } },
      ],
    });

    const { core } = await startAgentsCore(
      scriptedModel(() => ({ text: "ok" })),
      {
        capturePage,
        printer,
        now: manualClock().now,
      },
    );
    const sources = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(sources, "Budget.md", `# Budget\n\n${quote}\n`),
    ]);
    if (!doc) throw new Error("Document was not added.");
    const folder = await core.createLibraryGroup({ name: "Budgets", description: "Budget PDFs" });
    await core.assignDocumentGroup(doc.id, folder.id);

    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      folderIds: [folder.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const searchRes = resultText(
      await agent.callTool({ name: "search", arguments: { query: "difficult fiscal figure" } }),
    );
    const parsedSearch = JSON.parse(searchRes) as { passages?: { passageId?: string }[] };
    const passageId = parsedSearch.passages?.[0]?.passageId ?? shownPassages(searchRes)[0]?.id;
    if (!passageId) throw new Error(`Passage not found in agent search: ${searchRes}`);
    const citeRes = resultText(
      await agent.callTool({ name: "cite", arguments: { citations: [{ passageId, quote }] } }),
    );
    const parsedCite = JSON.parse(citeRes) as { citations?: { cite?: string | null }[] };
    const citeMarker = parsedCite.citations?.[0]?.cite;
    if (!citeMarker) throw new Error(`No cite marker in: ${citeRes}`);

    await agent.callTool({
      name: "create_mind",
      arguments: {
        title: "Pack",
        markdown: `See budget ${citeMarker}.`,
        folderId: folder.id,
      },
    });
    const mindId = (await core.listMinds())[0]?.id;
    if (!mindId) throw new Error("Mind was not created.");

    const client = await connectToMind(core, mindId);
    const docNode = readMind(client);
    let citationAttrs: Record<string, unknown> | null = null;
    docNode.descendants((node) => {
      if (node.type.name === "citation" && !citationAttrs) {
        citationAttrs = node.attrs as Record<string, unknown>;
      }
    });
    if (!citationAttrs) throw new Error("Citation node not found in created Mind.");
    await savedPage(core, citationAttrs as unknown as Parameters<typeof savedPage>[1]);

    const exported = await core.exportMind(mindId, { format: "source-pack" });
    expect(exported.citations).toBe(1);
    const body = printed[0]?.body ?? "";
    const marks = [...body.matchAll(/<span class="pack-mark" style="([^"]+)">/g)];
    // Both pieces on the same line merged by sameLine() into one highlight box covering x=40..260 (width 220/800 = 27.5%).
    expect(marks).toHaveLength(1);
    expect(marks[0]?.[1]).toContain("width:27.5%");
  });
});
