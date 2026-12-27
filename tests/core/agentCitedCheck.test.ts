/**
 * Cited search (`search` / `read_passages` with `cited: true`) in an outside check, and omitting
 * `explanation` on `supported` results (#3970).
 */
import { writeFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

const TIDES = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "Spring tides rise 3 metres at the harbour and neap tides rise 1 metre.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");

const TIDES_UPDATED = [
  "# Tides",
  "",
  "King tides arrive once each season along the outer estuary.",
  "",
  "Spring tides rise 4 metres at the harbour and neap tides rise 2 metres.",
].join("\n");

const NOTE_TEXT = [
  "Spring tides happen twice a month.",
  "Neap tides have the largest range of the month.",
  "Spring tides rise 3 metres at the harbour and reach the upper quay.",
  "Spring and neap tides together rise 4 metres at the harbour.",
].join("\n\n");

interface SearchOut {
  passages: { passageId: string; documentId: string; text: string }[];
  handles?: string;
}

interface ReadPassagesOut {
  passages?: { passageId: string; text: string }[];
  documents?: { documentId: string; text?: string }[];
  plan?: string;
  handles?: string;
}

interface CheckTaskOut {
  task: string;
  how: string;
  sentences: { n: number; text: string }[];
}

interface ReportedOut {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
  task?: string;
  how?: string;
  counts?: Record<string, number>;
}

interface CheckMindOut {
  claims: {
    sentence: string;
    result: string;
    says: string | null;
    document: string | null;
    location: string | null;
    quote: string | null;
    cite: string | null;
  }[];
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

function handleBefore(text: string, needle: string): string {
  const regex = /\[:[^\]]+\]/g;
  let last = "";
  let match = regex.exec(text);
  while (match !== null) {
    const start = match.index + match[0].length;
    const nextMatch = regex.exec(text);
    const segment = text.slice(start, nextMatch ? nextMatch.index : text.length);
    if (segment.includes(needle)) return match[0];
    last = match[0];
    match = nextMatch;
  }
  throw new Error(`No handle found before "${needle}" in "${text}" (last=${last})`);
}

async function setup() {
  const { core } = await startAgentsCore(checkingModel({}));
  const sources = await createSourceFolder();
  const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error("Tides was not added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(doc.id, coast.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  return { core, agent, doc, coast, filePath };
}

async function snapshotMarks(core: Awaited<ReturnType<typeof setup>>["core"], mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  try {
    return claimSpans(readMind(client), null).map((span) => ({
      sentence: span.sentence.text,
      state: span.check.state,
      says: span.check.says,
      evidence: span.check.evidence
        ? {
            documentName: span.check.evidence.documentName,
            quote: span.check.evidence.quote,
            check: span.check.evidence.check,
          }
        : null,
      unsupported: span.check.unsupported
        ? {
            word: span.check.unsupported.word,
            reason: span.check.unsupported.reason,
            quoted: span.check.unsupported.quoted?.quote ?? null,
          }
        : null,
      otherwise: span.check.otherwise ?? [],
      correction: span.check.correction
        ? {
            from: span.check.correction.from,
            choices: span.check.correction.choices.map((c) => c.wording),
          }
        : null,
      parts: (span.check.parts ?? []).map((part) => ({
        verdict: part.verdict,
        says: part.says,
        workedOut: part.workedOut ?? null,
        quotes: part.evidence.map((each) => each.quote),
      })),
    }));
  } finally {
    client.doc.destroy();
  }
}

describe("cited search and read_passages in an outside check (#3970)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=search(cited:true) and read_passages(cited:true) handles land in report_check identically to cite tokens across supported, contradicted, partly supported, and working verdicts (#3970); fails_when=cited handles diverge from cite tokens in report_check results or Note marks
  it("lands cited search and cited read_passages reports identically to cite tokens", async () => {
    const runMode = async (mode: "cited-search" | "cited-read" | "cite") => {
      const { core, agent, doc } = await setup();
      const { mindId } = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: { title: "Tides", markdown: NOTE_TEXT },
        }),
      );
      await removeCreatedTitle(core, mindId, "Tides");
      const task = structured<CheckTaskOut>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );

      let twice = "";
      let largest = "";
      let rise = "";

      if (mode === "cited-search") {
        const res = structured<SearchOut>(
          await agent.callTool({
            name: "search",
            arguments: { query: "spring tides harbour range", cited: true },
          }),
        );
        const combined = res.passages.map((p) => p.text).join("\n");
        twice = handleBefore(combined, "twice a month");
        largest = handleBefore(combined, "largest of the month");
        rise = handleBefore(combined, "rise 3 metres");
      } else if (mode === "cited-read") {
        const res = structured<ReadPassagesOut>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: doc.id, cited: true },
          }),
        );
        const combined = (res.passages ?? []).map((p) => p.text).join("\n");
        twice = handleBefore(combined, "twice a month");
        largest = handleBefore(combined, "largest of the month");
        rise = handleBefore(combined, "rise 3 metres");
      } else {
        const res = structured<SearchOut>(
          await agent.callTool({
            name: "search",
            arguments: { query: "spring tides harbour range" },
          }),
        );
        const citeQuote = async (quote: string) => {
          const out = structured<{ citations: { cite: string | null }[] }>(
            await agent.callTool({
              name: "cite",
              arguments: {
                citations: res.passages.map(({ passageId }) => ({ passageId, quote })),
              },
            }),
          );
          const found = out.citations.find((c) => c.cite !== null)?.cite;
          if (!found) throw new Error(`Missing cite for ${quote}`);
          return found;
        };
        twice = await citeQuote("Spring tides happen twice a month, at new moon and full moon.");
        largest = await citeQuote("The range of a spring tide is the largest of the month.");
        rise = await citeQuote(
          "Spring tides rise 3 metres at the harbour and neap tides rise 1 metre.",
        );
      }

      const reported = structured<ReportedOut & { mindId?: string }>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [
              { n: 1, verdict: "supported", cites: [twice] },
              {
                n: 2,
                verdict: "contradicted",
                cites: [largest],
                otherwise: [largest],
                explanation:
                  "The Document states spring tides have the largest range, not neap tides.",
                change: { replace: "Neap tides", with: "Spring tides" },
              },
              {
                n: 3,
                verdict: "partly supported",
                cites: [rise],
                explanation: "The Document gives the 3-metre rise, not reaching the upper quay.",
              },
              {
                n: 4,
                verdict: "supported",
                working: {
                  inputs: [
                    { name: "spring", value: 3, cite: rise },
                    { name: "neap", value: 1, cite: rise },
                  ],
                  expression: "spring + neap",
                  figure: "4 metres",
                },
              },
            ],
          },
        }),
      );
      const { mindId: _id, ...reportedRest } = reported;
      const marks = await snapshotMarks(core, mindId);
      return { reported: reportedRest, marks };
    };

    const byCite = await runMode("cite");
    const byCitedSearch = await runMode("cited-search");
    const byCitedRead = await runMode("cited-read");

    expect(byCitedSearch.reported).toEqual(byCite.reported);
    expect(byCitedRead.reported).toEqual(byCite.reported);
    expect(byCitedSearch.marks).toEqual(byCite.marks);
    expect(byCitedRead.marks).toEqual(byCite.marks);
    expect(byCitedSearch.reported).toMatchObject({ marked: 4, unconfirmed: [], unreported: [] });
  });

  // protects=supported results accept omitted explanations (storing null), preserve and show an explanation when given (such as a newer dated Document replacing an older one), send back a wrong-language explanation on supported, and keep explanations on non-supported verdicts (#3970, #4299); fails_when=omitted explanation fails, a given supported explanation is dropped, or wrong-language send-back skips a present supported explanation
  it("stores null when supported omits explanation, preserves a replaced note, and sends back a wrong-language explanation", async () => {
    const { core, agent } = await setup();
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Supported explanations", markdown: NOTE_TEXT },
      }),
    );
    await removeCreatedTitle(core, mindId, "Supported explanations");
    const task = structured<CheckTaskOut>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    const found = structured<SearchOut>(
      await agent.callTool({
        name: "search",
        arguments: { query: "spring tides harbour range", cited: true },
      }),
    );
    const combined = found.passages.map((p) => p.text).join("\n");
    const twice = handleBefore(combined, "twice a month");
    const largest = handleBefore(combined, "largest of the month");
    const rise = handleBefore(combined, "rise 3 metres");
    const replacedNote = "Replaced by the June 2026 amendment.";

    const reported = structured<ReportedOut>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: task.task,
          results: [
            {
              n: 1,
              verdict: "supported",
              cites: [twice],
            },
            {
              n: 2,
              verdict: "contradicted",
              cites: [largest],
              explanation: "The Document states spring tides have the largest range.",
            },
            {
              n: 3,
              verdict: "partly supported",
              cites: [rise],
              explanation: "The Document does not mention the upper quay.",
            },
            {
              n: 4,
              verdict: "supported",
              explanation: replacedNote,
              working: {
                inputs: [
                  { name: "spring", value: 3, cite: rise },
                  { name: "neap", value: 1, cite: rise },
                ],
                expression: "spring + neap",
                figure: "4 metres",
              },
            },
          ],
        },
      }),
    );
    expect(reported).toMatchObject({ marked: 4, unconfirmed: [], unreported: [] });

    const marks = await snapshotMarks(core, mindId);
    expect(marks[0]).toMatchObject({ state: "supported", says: null });
    expect(marks[1]).toMatchObject({
      state: "contradicted",
      says: "The Document states spring tides have the largest range.",
    });
    expect(marks[2]).toMatchObject({
      state: "unsupported",
      unsupported: {
        word: "partly-supported",
        reason: "The Document does not mention the upper quay.",
      },
    });
    expect(marks[3]).toMatchObject({ state: "supported", says: replacedNote });

    const checked = structured<CheckMindOut>(
      await agent.callTool({ name: "check_mind", arguments: { mindId, detail: "all" } }),
    );
    const omittedClaim = checked.claims.find(
      (c) => c.sentence === "Spring tides happen twice a month.",
    );
    expect(omittedClaim).toMatchObject({
      result: "supported",
      says: null,
      document: "Tides",
      quote: "Spring tides happen twice a month, at new moon and full moon.",
    });
    expect(omittedClaim?.cite).toMatch(/^\[cite:/);

    const workingReplacedClaim = checked.claims.find(
      (c) => c.sentence === "Spring and neap tides together rise 4 metres at the harbour.",
    );
    // A standing connection's reads are never known, so no agent sees its reasons (#4080).
    expect(workingReplacedClaim).toMatchObject({ result: "supported", says: null });

    const contradictedClaim = checked.claims.find(
      (c) => c.sentence === "Neap tides have the largest range of the month.",
    );
    expect(contradictedClaim).toMatchObject({
      result: "contradicted",
      says: "The range of a spring tide is the largest of the month.",
    });

    // Direct-quote supported with a replaced note stores and shows it; wrong-language explanation is sent back.
    const { mindId: replacedMindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Replaced and language",
          markdown: [
            "Spring tides happen twice a month.",
            "The range of a spring tide is the largest of the month.",
          ].join("\n\n"),
        },
      }),
    );
    await removeCreatedTitle(core, replacedMindId, "Replaced and language");
    const secondTask = structured<CheckTaskOut>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: replacedMindId } }),
    );
    const secondReport = structured<ReportedOut>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: replacedMindId,
          task: secondTask.task,
          results: [
            {
              n: 1,
              verdict: "supported",
              cites: [twice],
              explanation: replacedNote,
            },
            {
              n: 2,
              verdict: "supported",
              cites: [largest],
              explanation: "文档写的是大潮的潮差是一个月中最大的。",
            },
          ],
        },
      }),
    );
    expect(secondReport).toMatchObject({ marked: 2, unconfirmed: [], unreported: [] });
    expect(secondReport.next).toContain(
      translate("en", "agents.check.explainInEnglish", { sentences: "2" }),
    );
    const replacedMarks = await snapshotMarks(core, replacedMindId);
    expect(replacedMarks[0]).toMatchObject({ state: "supported", says: replacedNote });
    const replacedChecked = structured<CheckMindOut>(
      await agent.callTool({
        name: "check_mind",
        arguments: { mindId: replacedMindId, detail: "all" },
      }),
    );
    expect(
      replacedChecked.claims.find((c) => c.sentence === "Spring tides happen twice a month."),
    ).toMatchObject({ result: "supported", says: null });
  });

  // protects=re-reading a Document between cited search and report_check invalidates the handle and surfaces the changed-document notice, and notCited still refuses a cited-search handle (#3970); fails_when=stale or notCited handles are confirmed as supported
  it("reports changed Document handles when re-read before report_check and refuses notCited handles", async () => {
    const { core, agent, doc, coast, filePath } = await setup();
    const extraSources = await createSourceFolder();
    const [birds] = await addAndProcess(core, [
      await writeSourceFile(extraSources, "Birds.md", "# Birds\n\nGulls nest near the pier.\n"),
    ]);
    if (!birds) throw new Error("Birds was not added.");
    await core.assignDocumentGroup(birds.id, coast.id);
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Re-read check", markdown: "Spring tides happen twice a month." },
      }),
    );
    await removeCreatedTitle(core, mindId, "Re-read check");
    const task = structured<CheckTaskOut>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    const found = structured<SearchOut>(
      await agent.callTool({
        name: "search",
        arguments: { query: "spring tides twice", cited: true },
      }),
    );
    const staleHandle = handleBefore(found.passages[0]?.text ?? "", "twice a month");

    // 1. Re-read the Document between search and report_check -> handle is stale/changed.
    await writeFile(filePath, TIDES_UPDATED, "utf8");
    await core.reconcileDocuments();
    await waitForDocuments(core, (docs) => {
      const updated = docs.find((each) => each.id === doc.id);
      expect(updated?.status).toBe("ready");
      expect(updated?.contentHash).not.toBe(doc.contentHash);
    });

    const staleReport = structured<ReportedOut>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: task.task,
          results: [{ n: 1, verdict: "supported", cites: [staleHandle] }],
        },
      }),
    );
    expect(staleReport).toMatchObject({ marked: 0, unreported: [1] });
    expect(staleReport.how).toContain(
      translate("en", "agents.check.changedCites.one", {
        sentences: "1",
        documents: "“Tides”",
      }),
    );
    expect(await snapshotMarks(core, mindId)).toEqual([]);

    // 2. Fresh handle from the re-read Document, then User marks Document notCited -> refused.
    const freshSearch = structured<SearchOut>(
      await agent.callTool({
        name: "search",
        arguments: { query: "king tides estuary", cited: true },
      }),
    );
    const freshHandle = handleBefore(freshSearch.passages[0]?.text ?? "", "outer estuary");
    await core.setNotCited(doc.id, true);

    const notCitedReport = structured<ReportedOut>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: staleReport.task ?? task.task,
          results: [{ n: 1, verdict: "supported", cites: [freshHandle] }],
        },
      }),
    );
    expect(notCitedReport.marked).toBe(0);
    expect(notCitedReport.how).toContain(
      translate("en", "agents.check.unknownCites.one", { sentences: "1" }),
    );
    expect(await snapshotMarks(core, mindId)).toEqual([]);
  });

  // protects=a plain search made before a check never causes later cited searches or cited read_passages calls to emit a handles mismatch warning, while mismatched plan cited still emits handles (#3970); fails_when=plain search taints later cited calls with handles
  it("does not emit handles on cited search or read_passages after an earlier plain search", async () => {
    const { agent, doc, coast } = await setup();

    // Plain search before check.
    structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "spring tides" } }),
    );

    // Later cited search and cited read_passages carry no `handles` mismatch warning.
    const citedSearch = structured<SearchOut>(
      await agent.callTool({ name: "search", arguments: { query: "spring tides", cited: true } }),
    );
    expect(citedSearch.handles).toBeUndefined();

    const citedSingle = structured<ReadPassagesOut>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: doc.id, cited: true },
      }),
    );
    expect(citedSingle.handles).toBeUndefined();

    const citedPart = structured<ReadPassagesOut>(
      await agent.callTool({
        name: "read_passages",
        arguments: { folderId: coast.id, part: 1, cited: true },
      }),
    );
    expect(citedPart.handles).toBeUndefined();
    expect(citedPart.plan).toBeTruthy();

    // Asking the same cited plan with cited: false DOES emit the `handles` line.
    const mismatch = structured<ReadPassagesOut>(
      await agent.callTool({
        name: "read_passages",
        arguments: { plan: citedPart.plan, part: 1, cited: false },
      }),
    );
    expect(mismatch.handles).toBe(translate("en", "agents.read.handles.with"));
  });

  // protects=check rules returned by both public check flows and MCP Tool descriptions stay aligned: search/read_passages use cited:true for report_check, cite keeps path/Canvas/deck/Word without claiming report_check, and explanation is omitted for supported except when a newer dated Document replaced an older one (#3970, #4299); fails_when=rules from the public check responses or Tool descriptions contradict each other
  it("keeps check rules and MCP tool descriptions aligned on cited search and supported explanations", async () => {
    let givenRules = "";
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const client = await connectLegacyAgent(request.server);
        try {
          const targetId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const task = structured<CheckTaskOut>(
            await client.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
          );
          givenRules = task.how;
        } finally {
          await client.close();
        }
        return { kind: "finished", reply: "Checked." };
      },
    };
    const { core } = await startAgentsCore(checkingModel({}), { ownAi }, { modelSetUp: false });
    const sources = await createSourceFolder();
    const filePath = await writeSourceFile(sources, "Tides.md", TIDES);
    const [doc] = await addAndProcess(core, [filePath]);
    if (!doc) throw new Error("Tides was not added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    await core.assignDocumentGroup(doc.id, coast.id);
    await core.setAgentsEnabled(true);
    const { launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);

    const { tools } = await agent.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    const searchTool = byName.get("search");
    const readTool = byName.get("read_passages");
    const citeTool = byName.get("cite");
    expect(searchTool?.description).toContain("report_check");
    expect(readTool?.description).toContain("report_check");
    expect(citeTool?.description).toContain("Canvases, decks, Word");
    expect(citeTool?.description).toContain("file path");
    expect(citeTool?.description).not.toMatch(/\([^)]*report_check[^)]*\)/);
    expect(citeTool?.description).toMatch(/report_check,\s*pass `cited: true`/);

    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Rules alignment",
          folderId: coast.id,
          markdown: "Spring tides happen twice a month.",
        },
      }),
    );
    await removeCreatedTitle(core, mindId, "Rules alignment");
    const searchTask = structured<CheckTaskOut>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    const searchRules = searchTask.how;

    const done = new Promise<void>((resolve) => {
      core.on("agents.ownCheck", () => resolve());
    });
    const started = await core.checkItem({ item: { kind: "note", mindId } });
    expect(started.kind).toBe("own-ai");
    await done;
    expect(givenRules).not.toBe("");

    for (const rules of [searchRules, givenRules]) {
      expect(rules).toContain(`\`search\` (\`cited: true\`, folderIds ["${coast.id}"])`);
      expect(rules).toContain("`read_passages` (`cited: true`)");
      expect(rules).toContain("with no call to `cite`");
      expect(rules).toContain("`cite` the quote that decides it with the file's `path`");
      expect(rules).toContain(
        "`explanation` (one plain sentence in the note's language — on supported only for a quote in another language or to say a newer dated Document replaced an older one)",
      );
    }
    // The rules and the field each say when a supported sentence is explained: the same cases (#5125).
    const field = JSON.stringify(byName.get("report_check")?.inputSchema);
    for (const text of [searchRules, givenRules, field]) {
      const [when] = /on supported only [^).]*/.exec(text) ?? [];
      expect(when).toContain("quote");
      expect(when).toContain("in another language");
      expect(when).toContain("replaced");
    }
    expect(searchRules).not.toContain("Get a Citation with `cite`");
    expect(givenRules).not.toContain("and `cite` the quote that decides it;");
  });
});
