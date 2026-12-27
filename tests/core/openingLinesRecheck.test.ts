/**
 * Two-part Note framing and opt-in opening-line ties (#4873): editing an ordinary introduction
 * above the first heading or an outer section's opening lines keeps every result below it, while
 * tying opening lines (on any sentence of a check) ties every result of that check below those
 * lines—including earlier pages—across conversation, background Check button, and connected AI.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentCheckFrame } from "../../src/core/agents/access";
import {
  type AgentLaunch,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { claimSpans, claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { writeVerification } from "../../src/shared/verification";
import {
  buildAgentShim,
  connectLegacyAgent,
  setAsideHeading,
  startAgentsCore,
} from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const DOC_TEXT = [
  "Harbour review facts:",
  "Every berth, terminal and ferry in this report is confirmed in the 2025 maritime register.",
  "North Terminal handled 450, 620, 710, and 840 thousand tonnes across berths 1 to 4.",
  "South Terminal handled 310, 420, 530, and 640 thousand tonnes across berths 5 to 8.",
  "东港一号泊位2025财年吞吐量为450千吨，二号泊位为620千吨，三号泊位为710千吨，四号泊位为840千吨。",
].join("\n");

const QUOTE_EN =
  "Every berth, terminal and ferry in this report is confirmed in the 2025 maritime register.";
const QUOTE_ZH =
  "东港一号泊位2025财年吞吐量为450千吨，二号泊位为620千吨，三号泊位为710千吨，四号泊位为840千吨。";

interface DrawnSentence {
  n: number;
  text: string;
  frame?: number;
}

interface DrawnPage {
  task?: string;
  how?: string;
  frames?: AgentCheckFrame[];
  sentences?: DrawnSentence[];
}

interface ReportOut {
  marked: number;
  task?: string;
  frames?: AgentCheckFrame[];
  sentences?: DrawnSentence[];
  unconfirmed?: number[];
  framingChanged?: number[];
}

const structured = <T>(result: unknown): T => {
  const res = result as { isError?: boolean; structuredContent?: T; content?: unknown };
  if (res.isError || res.structuredContent === undefined) {
    throw new Error(`Unexpected tool error: ${JSON.stringify(res)}`);
  }
  return res.structuredContent;
};

const wordsOf = (element: Y.XmlElement): string =>
  element
    .toArray()
    .map((child) =>
      child instanceof Y.XmlText
        ? (child.toDelta() as { insert: unknown }[])
            .map((run) => (typeof run.insert === "string" ? run.insert : ""))
            .join("")
        : child instanceof Y.XmlElement
          ? wordsOf(child)
          : "",
    )
    .join("");

function retypeParagraph(client: MindClient, from: string, to: string): void {
  client.doc.transact(() => {
    const walk = (parent: Y.XmlFragment | Y.XmlElement): Y.XmlElement | null => {
      for (const child of parent.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (
          (child.nodeName === "paragraph" || child.nodeName === "heading") &&
          wordsOf(child) === from
        ) {
          return child;
        }
        const nested = walk(child);
        if (nested) return nested;
      }
      return null;
    };
    const target = walk(client.blocks);
    if (!target) throw new Error(`Paragraph not found: ${from}`);
    const xmlText = target.get(0);
    if (!(xmlText instanceof Y.XmlText)) throw new Error(`Expected XmlText in: ${from}`);
    let at = 0;
    while (at < from.length && from[at] === to[at]) at++;
    xmlText.delete(at, from.length - at);
    xmlText.insert(at, to.slice(at));
  });
}

async function needsRecheckSentences(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  folderId: string,
  mindId: string,
  client: MindClient,
): Promise<{
  recheckContext: string[];
  recheckEdited: string[];
  supported: string[];
  marksByText: Map<string, ClaimCheckAttributes>;
}> {
  await client.settled();
  const documents = await core.listDocuments();
  const { lines } = await core.judgedWithNow(mindId);
  const { claims } = claimsOf(readMind(client), {
    footing: "not-yet-known",
    versions: new Map(documents.map((each) => [each.id, each.contentHash])),
    folderId,
    scope: null,
    judgedNow: new Map(Object.entries(lines)),
  });
  const recheckContext: string[] = [];
  const recheckEdited: string[] = [];
  const supported: string[] = [];
  for (const { sentence, shown } of claims) {
    const text = sentence.text.trim();
    if (shown.state === "needs-recheck" && shown.why === "context") recheckContext.push(text);
    else if (shown.state === "needs-recheck" && shown.why === "edited") recheckEdited.push(text);
    else if (shown.state === "supported") supported.push(text);
  }
  const marksByText = new Map<string, ClaimCheckAttributes>();
  for (const span of claimSpans(readMind(client), null)) {
    marksByText.set(span.sentence.text.trim(), span.check);
  }
  return {
    recheckContext: recheckContext.sort(),
    recheckEdited: recheckEdited.sort(),
    supported: supported.sort(),
    marksByText,
  };
}

function makeRunner(runFn: (agent: Agent, request: RunRequest) => Promise<RunEnd>) {
  let failure: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: (client) => client === "claude-code",
    async purge() {
      return true;
    },
    async run(request) {
      request.started?.();
      const agent = await connectLegacyAgent(request.server as AgentLaunch);
      try {
        return await runFn(agent, request);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        await agent.close().catch(() => {});
      }
    },
  };
  return { adapter, failure: () => failure };
}

async function setupEnv(
  markdown: string,
  runFn?: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
) {
  await buildAgentShim();
  const runner = runFn ? makeRunner(runFn) : null;
  const filesAdapters = runner ? await ownAiWithFiles(runner.adapter, true) : undefined;
  const { core } = await startAgentsCore(checkingModel({}), filesAdapters, { modelSetUp: false });
  await core.setAgentsEnabled(true);
  const sources = await createSourceFolder();
  const folder = await core.createLibraryGroup({ name: "Harbours", description: "" });
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Register.md", DOC_TEXT),
  ]);
  if (!doc) throw new Error("Failed to add Register.md");
  await core.assignDocumentGroup(doc.id, folder.id);
  const connected = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(connected.launch);
  const created = structured<{ mindId: string }>(
    await agent.callTool({
      name: "create_mind",
      arguments: { title: "Harbour report", folderId: folder.id, markdown },
    }),
  );
  const mindId = created.mindId;
  const client = await connectToMind(core, mindId);
  await client.settled();
  // `create_mind` prepends an H1 for `title` unless the markdown already starts with one; remove
  // that synthetic title heading so tests can exercise lines above the first heading directly.
  if (!markdown.startsWith("# Harbour report")) {
    client.doc.transact(() => {
      const first = client.blocks.get(0);
      if (
        first instanceof Y.XmlElement &&
        first.nodeName === "heading" &&
        wordsOf(first) === "Harbour report"
      ) {
        client.blocks.delete(0, 1);
      }
    });
    await client.settled();
  }

  const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "maritime register" } }),
  );
  const citeOf = async (quote: string) => {
    const res = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: passages.map(({ passageId }) => ({ passageId, quote })),
        },
      }),
    );
    const hit = res.citations.find((each) => each.cite !== null)?.cite;
    if (!hit) throw new Error(`Could not cite: ${quote}`);
    return hit;
  };
  const citeEn = await citeOf(QUOTE_EN);
  const citeZh = await citeOf(QUOTE_ZH);

  for (const line of markdown.split("\n")) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line)?.[1];
    if (heading && (heading !== "Harbour report" || markdown.startsWith("# Harbour report"))) {
      await setAsideHeading(agent, mindId, heading);
    }
  }

  const endedTurns: { state: string }[] = [];
  const offTurn = core.on("agents.noteTurn", (ev) => {
    if (ev.state !== "working") endedTurns.push({ state: ev.state });
  });
  const checkEnds: { outcome: string }[] = [];
  const offCheck = core.on("agents.ownCheck", (ev) => {
    checkEnds.push({ outcome: ev.outcome });
  });
  const offConsent = core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  return {
    core,
    folderId: folder.id,
    mindId,
    client,
    pairingId: connected.pairing.id,
    agent,
    citeEn,
    citeZh,
    runner,
    endedTurns,
    checkEnds,
    cleanup: async () => {
      offTurn();
      offCheck();
      offConsent();
      await agent.close().catch(() => {});
      client.doc.destroy();
      await core.close();
    },
  };
}

async function markIntroOnly(
  env: Awaited<ReturnType<typeof setupEnv>>,
  intro: string,
): Promise<void> {
  const prep = structured<DrawnPage>(
    await env.agent.callTool({ name: "check_mind_yourself", arguments: { mindId: env.mindId } }),
  );
  const introItem = (prep.sentences ?? []).find((each) => each.text === intro);
  if (!introItem) return;
  await env.agent.callTool({
    name: "report_check",
    arguments: {
      mindId: env.mindId,
      task: prep.task ?? "",
      results: [{ n: introItem.n, verdict: "supported", cites: [env.citeEn] }],
    },
  });
}

describe("Opening-line framing ties (#4873)", () => {
  // protects=editing an ordinary introduction above the first heading or in an outer section keeps every result below it across conversation, background Check button, and connected AI (#4873); fails_when=editing an ordinary intro asks for a new check of sentences under headings
  it.each(["conversation", "background", "connected"] as const)(
    "keeps every result below an ordinary introduction edited on %s check",
    async (way) => {
      const introTop = "This draft summarizes our 2025 harbour review.";
      const introSecond = "The review was prepared for the quarterly board.";
      const outerIntro = "North Coast covers two regional terminals.";
      const s1 = "Berth 1 handled 450 thousand tonnes in 2025.";
      const s2 = "Berth 2 handled 620 thousand tonnes in 2025.";
      const s3 = "Berth 3 handled 710 thousand tonnes in 2025.";
      const s4 = "Berth 4 handled 840 thousand tonnes in 2025.";
      const markdown = [
        introTop,
        introSecond,
        "# North Coast",
        outerIntro,
        "## North Terminal",
        `- ${s1}\n- ${s2}`,
        "## East Terminal",
        `- ${s3}\n- ${s4}`,
      ].join("\n\n");

      const sawOpeningInFrame: string[] = [];
      let howText = "";

      const runCheck = async (agent: Agent, mindId: string, cite: unknown) => {
        let page = structured<DrawnPage>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        howText = page.how ?? "";
        while (page.task && page.sentences && page.sentences.length > 0) {
          for (const frame of page.frames ?? []) {
            if (frame.opening) sawOpeningInFrame.push(frame.opening);
          }
          const res = structured<ReportOut>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: page.task,
                results: page.sentences.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [cite],
                })),
              },
            }),
          );
          page = res;
        }
      };

      const env = await setupEnv(markdown, async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const dir = filesFolderOf(request);
        const cite = dir ? await fileCitation(dir, QUOTE_EN) : env.citeEn;
        await runCheck(agent, mindId, cite);
        return { kind: "finished", reply: "Checked." };
      });

      try {
        if (way === "conversation") {
          await env.core.askInNote({
            mindId: env.mindId,
            pairingId: env.pairingId,
            words: "Check this Note.",
          });
          await expect.poll(() => env.endedTurns.length, { timeout: 30_000 }).toBe(1);
          expect(env.runner?.failure()).toBeNull();
        } else if (way === "background") {
          const started = await env.core.checkWithOwnAi(env.mindId);
          expect(started.kind).toBe("started");
          await expect.poll(() => env.checkEnds.length, { timeout: 30_000 }).toBe(1);
          expect(env.runner?.failure()).toBeNull();
        } else {
          await runCheck(env.agent, env.mindId, env.citeEn);
        }

        expect(howText).toContain("`opening: true`");
        expect(sawOpeningInFrame.some((text) => text.includes(introSecond))).toBe(true);

        // Edit one word in the second top introduction sentence and in the outer H1's opening line.
        retypeParagraph(env.client, introSecond, "The review was prepared for the annual board.");
        retypeParagraph(env.client, outerIntro, "North Coast covers three regional terminals.");

        const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
        expect(after.recheckContext).toEqual([]);
        expect(after.recheckEdited).toEqual(
          [
            "The review was prepared for the annual board.",
            "North Coast covers three regional terminals.",
          ].sort(),
        );
        expect(after.supported).toEqual([introTop, s1, s2, s3, s4].sort());
      } finally {
        await env.cleanup();
      }
    },
    60_000,
  );

  // protects=when ANY sentence of a check sets opening: true (even on a later page), every result of that check below those opening lines (including earlier pages) is retroactively tied in English and Chinese across conversation, background, and connected AI (#4873); fails_when=earlier or later pages below the opening line stay Supported after changing unit, scale, period, or scope
  it.each([
    [
      "conversation",
      "English unit change",
      "All amounts below are in thousands of USD for FY2025.",
      "All amounts below are in millions of USD for FY2025.",
      QUOTE_EN,
      (i: number) => `North berth ${i} revenue was ${400 + i}.`,
    ],
    [
      "background",
      "Chinese unit and period change",
      "以下所有金额除另有说明外均以千美元计，均为2025财年数据。",
      "以下所有金额除另有说明外均以百万美元计，均为2026财年数据。",
      QUOTE_ZH,
      (i: number) => `东港第${i}号泊位吞吐量为${400 + i}。`,
    ],
    [
      "connected",
      "English scope/group change",
      "Figures below cover North Coast scheduled sailings only.",
      "Figures below cover South Coast scheduled sailings only.",
      QUOTE_EN,
      (i: number) => `Terminal ${i} handled ${400 + i} sailings.`,
    ],
  ] as const)(
    "retroactively ties all results below opening lines when a later sentence sets opening: true (%s: %s)",
    async (way, _label, openingBefore, openingAfter, quote, sentenceOf) => {
      const bodySentences = Array.from({ length: 8 }, (_, i) => sentenceOf(i + 1));
      const markdown = [
        openingBefore,
        "## Section A",
        ...bodySentences.slice(0, 4),
        "## Section B",
        ...bodySentences.slice(4),
      ].join("\n\n");

      let tieSentOnN: number | null = null;

      const runCheck = async (agent: Agent, mindId: string, cite: unknown) => {
        let page = structured<DrawnPage>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        while (page.task && page.sentences && page.sentences.length > 0) {
          const batch = page.sentences;
          // Only set `opening: true` on sentence 6 (on page 2 in shared checks, or near the end of page 1 in direct checks),
          // leaving earlier sentences (including page 1) and later sentences (7..8) without `opening: true`.
          const targetSentence = batch.find((s) => s.text === bodySentences[5]);
          if (targetSentence) tieSentOnN = targetSentence.n;
          const res = structured<ReportOut>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: page.task,
                results: batch.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [cite],
                  ...(s.text === bodySentences[5] && { opening: true }),
                })),
              },
            }),
          );
          page = res;
        }
      };

      const env = await setupEnv(markdown, async (agent, request) => {
        const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
        const dir = filesFolderOf(request);
        const cite = dir
          ? await fileCitation(dir, quote)
          : quote === QUOTE_ZH
            ? env.citeZh
            : env.citeEn;
        await runCheck(agent, mindId, cite);
        return { kind: "finished", reply: "Checked." };
      });

      try {
        if (way === "conversation") {
          await env.core.askInNote({
            mindId: env.mindId,
            pairingId: env.pairingId,
            words: "Check this Note.",
          });
          await expect.poll(() => env.endedTurns.length, { timeout: 30_000 }).toBe(1);
          expect(env.runner?.failure()).toBeNull();
        } else if (way === "background") {
          const started = await env.core.checkWithOwnAi(env.mindId);
          expect(started.kind).toBe("started");
          await expect.poll(() => env.checkEnds.length, { timeout: 30_000 }).toBe(1);
          expect(env.runner?.failure()).toBeNull();
        } else {
          await runCheck(env.agent, env.mindId, env.citeEn);
        }

        expect(tieSentOnN).not.toBeNull();
        const before = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
        expect(before.supported).toHaveLength(9);
        // Every body sentence (including page 1's sentences reported BEFORE sentence 6) now carries `opening`.
        for (const text of bodySentences) {
          expect(before.marksByText.get(text)?.judgedWith?.opening).toEqual(expect.any(String));
        }

        retypeParagraph(env.client, openingBefore, openingAfter);
        const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
        expect(after.recheckContext).toEqual([...bodySentences].sort());
        expect(after.recheckEdited).toEqual([openingAfter]);
      } finally {
        await env.cleanup();
      }
    },
    60_000,
  );

  // protects=outer-section opening ties are scoped to their outer section when there are no top opening lines, and pre-#4873 legacy `framing` marks stay standing until their next check (#4873); fails_when=tying one H1's opening line ties an unrelated sibling H1 or breaks pre-#4873 marks
  it("scopes outer-section opening ties to that outer section and keeps pre-#4873 legacy framing marks standing", async () => {
    const northOpening = "North amounts are in thousands.";
    const southOpening = "South section reviews southern terminals.";
    const northClaim = "North berth revenue was 450.";
    const southClaim = "South berth revenue was $2.1 million.";
    const markdown = [
      "# North",
      northOpening,
      "## Berth N1",
      northClaim,
      "# South",
      southOpening,
      "## Berth S1",
      southClaim,
    ].join("\n\n");

    const env = await setupEnv(markdown);
    try {
      const drawn = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: drawn.task ?? "",
          results: (drawn.sentences ?? []).map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: [env.citeEn],
            ...(s.text === northClaim && { opening: true }),
          })),
        },
      });

      const initial = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
      expect(initial.marksByText.get(northClaim)?.judgedWith?.opening).toEqual(expect.any(String));
      expect(initial.marksByText.get(southClaim)?.judgedWith?.opening).toBeUndefined();

      retypeParagraph(env.client, southOpening, "South section reviews coastal terminals.");
      const afterSouthEdit = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      expect(afterSouthEdit.recheckContext).toEqual([]);
      expect(afterSouthEdit.supported).toContain(southClaim);
      expect(afterSouthEdit.supported).toContain(northClaim);

      retypeParagraph(env.client, northOpening, "North amounts are in millions.");
      const afterNorthEdit = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      expect(afterNorthEdit.recheckContext).toEqual([northClaim]);
      expect(afterNorthEdit.supported).toContain(southClaim);

      // A pre-#4873 result stored with legacy `judgedWith: { framing }` stays standing until its
      // next check, and still reacts to edits of its opening line as before.
      const setSouthMark = (judgedWith: ClaimCheckAttributes["judgedWith"]) => {
        env.client.doc.transact(() => {
          for (const child of env.client.blocks.toArray()) {
            if (!(child instanceof Y.XmlElement) || wordsOf(child) !== southClaim) continue;
            const xmlText = child.get(0);
            if (!(xmlText instanceof Y.XmlText)) continue;
            const existing = initial.marksByText.get(southClaim);
            if (!existing) continue;
            xmlText.format(0, xmlText.length, {
              [CLAIM_CHECK_MARK]: { ...existing, judgedWith },
            });
          }
        });
      };
      const existingSouth = initial.marksByText.get(southClaim);
      expect(existingSouth).toBeDefined();
      setSouthMark({ framing: "probe" });
      await env.client.settled();
      const probed = await env.core.judgedWithNow(env.mindId);
      const southLegacyDigest = existingSouth ? probed.lines[existingSouth.id]?.framing : undefined;
      expect(southLegacyDigest).toEqual(expect.any(String));
      setSouthMark({ framing: southLegacyDigest ?? "" });
      const beforeLegacyEdit = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      expect(beforeLegacyEdit.supported).toContain(southClaim);
      retypeParagraph(
        env.client,
        "South section reviews coastal terminals.",
        "South section reviews southern coastal terminals.",
      );
      const afterLegacyEdit = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      expect(afterLegacyEdit.recheckContext).toContain(southClaim);
    } finally {
      await env.cleanup();
    }
  });

  // protects=results stored before opening lines were split off (#4873) stand after the update under an introduction longer than what is read above a sentence, tied as they were stored; fails_when=the text they were tied to is put together or cut otherwise
  it("keeps results stored before #4873 under a long introduction, as they were tied then", async () => {
    const intro = (part: string) =>
      `This ${part} part of the introduction ${"sets out the harbours, their owners and the years they were built in, ".repeat(12)}and ends here.`;
    const markdown = [
      ...["first", "second", "third"].map(intro),
      "## Berths",
      "The two berths of the year:",
      "- Berth 1 handled 450 thousand tonnes.\n- Berth 2 handled 620 thousand tonnes.",
      "## Ferries",
      "The ferry ran 310 days.",
    ].join("\n\n");
    // Written by the build before #4873, from this Note.
    const stored: Record<string, string> = {
      "Berth 1 handled 450 thousand tonnes.": "CtftJPqMfYmH4NLM2Bb1Gn",
      "Berth 2 handled 620 thousand tonnes.": "CtftJPqMfYmH4NLM2Bb1Gn",
      "The ferry ran 310 days.": "liRUwmotOxn_mAHSZAJqcV",
    };
    const env = await setupEnv(markdown);
    try {
      const drawn = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: drawn.task ?? "",
          results: (drawn.sentences ?? []).map(({ n }) => ({
            n,
            verdict: "supported",
            cites: [env.citeEn],
          })),
        },
      });
      const { marksByText } = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      const restore = (parent: Y.XmlFragment | Y.XmlElement) => {
        for (const child of parent.toArray()) {
          if (!(child instanceof Y.XmlElement)) continue;
          const words = wordsOf(child);
          const mark = marksByText.get(words);
          const framing = stored[words];
          const text = child.get(0);
          if (child.nodeName === "paragraph" && mark && framing && text instanceof Y.XmlText) {
            text.format(0, text.length, {
              [CLAIM_CHECK_MARK]: { ...mark, judgedWith: { framing } },
            });
          } else restore(child);
        }
      };
      env.client.doc.transact(() => restore(env.client.blocks));
      const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
      for (const [words, framing] of Object.entries(stored)) {
        expect(after.marksByText.get(words)?.judgedWith).toEqual({ framing });
        expect(after.supported).toContain(words);
      }
      expect(after.recheckContext).toEqual([]);
    } finally {
      await env.cleanup();
    }
  });

  // protects=mid-check edits to an ordinary intro never refuse report_check while mid-check edits to a tied opening line refuse stale results (#4873); fails_when=mid-check opening edits behave inconsistently
  it("handles mid-check opening edits without refusing untied checks while refusing tied ones", async () => {
    const intro = "This draft summarizes Q3 harbour traffic.";
    const s1 = "Berth 1 handled 450 thousand tonnes in 2025.";
    const s2 = "Berth 2 handled 620 thousand tonnes in 2025.";
    const markdown = [intro, "## North Terminal", s1, s2].join("\n\n");

    const env = await setupEnv(markdown);
    try {
      // Mark the intro first so the draw under test only contains s1 and s2 under `## North Terminal`.
      const prepDraw = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      const introSentence = (prepDraw.sentences ?? []).find((s) => s.text === intro);
      expect(introSentence).toBeDefined();
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: prepDraw.task ?? "",
          results: [{ n: introSentence?.n ?? 1, verdict: "supported", cites: [env.citeEn] }],
        },
      });

      // 1. Mid-check edit to ordinary intro does NOT trigger framingChanged when opening is not tied.
      const firstDraw = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      expect((firstDraw.sentences ?? []).map((s) => s.text)).toEqual([s1, s2]);
      retypeParagraph(env.client, intro, "This draft summarizes Q3 2025 harbour traffic.");
      await env.client.settled();
      const firstReport = structured<ReportOut>(
        await env.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: env.mindId,
            task: firstDraw.task ?? "",
            results: (firstDraw.sentences ?? []).map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [env.citeEn],
            })),
          },
        }),
      );
      expect(firstReport.marked).toBe(2);
      expect(firstReport.framingChanged ?? []).toEqual([]);
      await env.client.settled();

      // Re-mark the edited intro so the second draw holds only [s1, s2] under `## North Terminal`.
      const markEditedIntro = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      expect((markEditedIntro.sentences ?? []).map((s) => s.text)).toEqual([
        "This draft summarizes Q3 2025 harbour traffic.",
      ]);
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: markEditedIntro.task ?? "",
          results: [{ n: 1, verdict: "supported", cites: [env.citeEn] }],
        },
      });
      await env.client.settled();

      // 2. Mid-check edit to an opening line DOES trigger framingChanged when the AI reports `opening: true`.
      // Edit s1 and s2 so the second draw holds only [s1, s2] while the intro itself stays marked.
      const s1Edited = "Berth 1 handled 451 thousand tonnes in 2025.";
      const s2Edited = "Berth 2 handled 621 thousand tonnes in 2025.";
      retypeParagraph(env.client, s1, s1Edited);
      retypeParagraph(env.client, s2, s2Edited);
      await env.client.settled();
      const secondDraw = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      expect((secondDraw.sentences ?? []).map((s) => s.text)).toEqual([s1Edited, s2Edited]);
      retypeParagraph(
        env.client,
        "This draft summarizes Q3 2025 harbour traffic.",
        "All amounts below are in millions of USD.",
      );
      await env.client.settled();
      const secondReport = structured<ReportOut & { changed?: number[] }>(
        await env.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: env.mindId,
            task: secondDraw.task ?? "",
            results: (secondDraw.sentences ?? []).map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [env.citeEn],
              opening: true,
            })),
          },
        }),
      );
      expect(secondReport.marked).toBe(0);
      expect(secondReport.changed).toEqual([1, 2]);
    } finally {
      await env.cleanup();
    }
  });

  // protects=real 32-sentence report edit matrix (acceptance criterion 4): editing ordinary top intro or outer H1 intro asks 0 sentences below to recheck, while headings, list lead-ins, table captions, and tied unit opening lines ask the exact expected sentences (#4873); fails_when=any edit asks the wrong count of sentences to check again
  it("measures exact recheck counts on a 32-sentence report for every edit type", async () => {
    const intro1 = "This report reviews 2025 harbour traffic across four terminals.";
    const intro2 = "Prepared for the December board meeting.";
    const h1Opening = "Northern division covers North and East terminals.";
    const leadIn = "Key North berth figures for Q3:";
    const tableCaption = "Table 1: South terminal summary.";
    const northBullets = Array.from(
      { length: 4 },
      (_, i) => `North bullet berth ${i + 1} handled ${410 + i} thousand tonnes.`,
    );
    const northProse = Array.from(
      { length: 4 },
      (_, i) => `North prose berth ${i + 5} handled ${450 + i} thousand tonnes.`,
    );
    const eastProse = Array.from(
      { length: 6 },
      (_, i) => `East berth ${i + 1} handled ${510 + i} thousand tonnes.`,
    );
    const westProse = Array.from(
      { length: 12 },
      (_, i) => `West berth ${i + 1} handled ${610 + i} thousand tonnes.`,
    );
    const tableRows = [
      ["Berth S1", "Handled 310 thousand tonnes.", "On schedule at 98%."],
      ["Berth S2", "Handled 420 thousand tonnes.", "On schedule at 97%."],
    ];
    // Total sentences: 2 (top intro) + 1 (H1 opening) + 1 (lead-in) + 4 (north bullets)
    // + 4 (north prose) + 6 (east prose) + 12 (west prose) + 4 (table value cells) = 34 sentences (30 under headings beyond openings/lead-in).
    const markdown = [
      intro1,
      intro2,
      "# Northern Division",
      h1Opening,
      "## North Terminal",
      leadIn,
      northBullets.map((b) => `- ${b}`).join("\n"),
      ...northProse,
      "## East Terminal",
      ...eastProse,
      "# Western Division",
      "## West Terminal",
      ...westProse,
      "## South Summary",
      tableCaption,
      [
        "| Berth | Volume | Reliability |",
        "| --- | --- | --- |",
        ...tableRows.map(([b, v, r]) => `| ${b} | ${v} | ${r} |`),
      ].join("\n"),
    ].join("\n\n");

    const env = await setupEnv(markdown);
    try {
      const drawn = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      expect(sentences.length).toBeGreaterThanOrEqual(32);
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: drawn.task ?? "",
          results: sentences.map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: [env.citeEn],
          })),
        },
      });

      // 1. Ordinary top introduction edited -> 0 sentences below asked to check again.
      retypeParagraph(env.client, intro2, "Prepared for the January board meeting.");
      expect(
        (await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client))
          .recheckContext,
      ).toHaveLength(0);

      // 2. Ordinary outer H1 opening line edited -> 0 sentences below asked to check again.
      retypeParagraph(
        env.client,
        h1Opening,
        "Northern division covers North and East coast terminals.",
      );
      expect(
        (await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client))
          .recheckContext,
      ).toHaveLength(0);

      // 3. List lead-in edited -> exactly the 4 bullets it leads into ask to check again.
      retypeParagraph(env.client, leadIn, "Key North berth figures for Q4:");
      expect(
        (await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client))
          .recheckContext,
      ).toEqual([...northBullets].sort());
      retypeParagraph(env.client, "Key North berth figures for Q4:", leadIn);

      // 4. Table caption edited -> all 6 body cells of the 2x3 table ask to check again.
      retypeParagraph(env.client, tableCaption, "Table 1: Revised South terminal summary.");
      expect(
        (await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client))
          .recheckContext,
      ).toHaveLength(6);
      retypeParagraph(env.client, "Table 1: Revised South terminal summary.", tableCaption);

      // 5. Section heading edited -> every sentence under `## East Terminal` (6 sentences) asks to check again.
      retypeParagraph(env.client, "East Terminal", "East Coast Terminal");
      expect(
        (await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client))
          .recheckContext,
      ).toEqual([...eastProse].sort());
      retypeParagraph(env.client, "East Coast Terminal", "East Terminal");

      // 6. Same 34-sentence report re-checked when opening line sets the unit and one sentence sets `opening: true`:
      //    editing the top unit line asks ALL 32 sentences below the first heading to check again (the 2 top intro lines are not below it).
      retypeParagraph(env.client, intro1, "All amounts below are in thousands of USD.");
      const tiedDraw = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId, again: true },
        }),
      );
      const tiedSentences = tiedDraw.sentences ?? [];
      await env.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: env.mindId,
          task: tiedDraw.task ?? "",
          results: tiedSentences.map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: [env.citeEn],
            ...(s.text === westProse[0] && { opening: true }),
          })),
        },
      });
      retypeParagraph(
        env.client,
        "All amounts below are in thousands of USD.",
        "All amounts below are in millions of USD.",
      );
      const afterUnitChange = await needsRecheckSentences(
        env.core,
        env.folderId,
        env.mindId,
        env.client,
      );
      expect(afterUnitChange.recheckContext).toHaveLength(tiedSentences.length - 2);
    } finally {
      await env.cleanup();
    }
  });

  // protects=opening edited while a page is held and reported unflagged, then a later page flags opening: true, asks every result of the held page again (and the same inside one report) (#4873); fails_when=applyPlanned ties with live opening digest instead of the handed-out contextKey digest or drops flagged sentences from the same report
  it("asks held-page results again when the opening changes before an unflagged report and a later page (or the same report) flags opening", async () => {
    const openingBefore = "All figures are in thousands of tonnes.";
    const openingAfter = "All figures are in millions of tonnes.";
    const bullets = Array.from(
      { length: 24 },
      (_, i) => `Berth ${i + 1} handled ${410 + i} units in 2025.`,
    );
    const markdown = [openingBefore, "## North Terminal", ...bullets].join("\n\n");

    // 1. Across pages (conversation check holds page 1 while opening changes, reports page 1 unflagged, then page 2 flags opening: true).
    const heldPageTexts: string[] = [];
    let editedAfterFirstDraw = false;
    let flaggedLaterPage = false;
    let envRef: Awaited<ReturnType<typeof setupEnv>> | null = null;

    const envMulti = await setupEnv(markdown, async (agent, request) => {
      const mindId = request.prompt.match(/mindId: ([a-f0-9-]+)/)?.[1] ?? "";
      const dir = filesFolderOf(request);
      const cite = dir ? await fileCitation(dir, QUOTE_EN) : envRef?.citeEn;
      let page = structured<DrawnPage>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      let pageIndex = 0;
      while (page.task && page.sentences && page.sentences.length > 0) {
        pageIndex += 1;
        const batch = page.sentences;
        if (pageIndex === 1) {
          for (const s of batch) {
            if (bullets.includes(s.text)) heldPageTexts.push(s.text);
          }
          if (envRef) {
            retypeParagraph(envRef.client, openingBefore, openingAfter);
            await envRef.client.settled();
            editedAfterFirstDraw = true;
          }
          page = structured<ReportOut>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: page.task,
                results: batch.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [cite],
                })),
              },
            }),
          );
          continue;
        }
        // Page 2+: flag opening: true on the last sentence so earlier page 1 results are tied retroactively.
        const flagLast = !flaggedLaterPage;
        if (flagLast) flaggedLaterPage = true;
        const lastN = batch[batch.length - 1]?.n;
        page = structured<ReportOut>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: page.task,
              results: batch.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [cite],
                ...(flagLast && s.n === lastN && { opening: true }),
              })),
            },
          }),
        );
        // Stop right after the retroactive tie page so we can inspect the held page's marks before re-check.
        break;
      }
      return { kind: "finished", reply: "Checked." };
    });
    envRef = envMulti;
    try {
      await envMulti.core.askInNote({
        mindId: envMulti.mindId,
        pairingId: envMulti.pairingId,
        words: "Check this note.",
      });
      await expect.poll(() => envMulti.endedTurns.length, { timeout: 30_000 }).toBe(1);
      expect(envMulti.runner?.failure()).toBeNull();
      expect(editedAfterFirstDraw).toBe(true);
      expect(flaggedLaterPage).toBe(true);
      expect(heldPageTexts.length).toBeGreaterThan(0);

      const state = await needsRecheckSentences(
        envMulti.core,
        envMulti.folderId,
        envMulti.mindId,
        envMulti.client,
      );
      for (const text of heldPageTexts) {
        expect(state.recheckContext).toContain(text);
        expect(state.supported).not.toContain(text);
      }
    } finally {
      await envMulti.cleanup();
    }

    // 2. Inside one report: page drawn under "thousands", opening edited to "millions", earlier sentences reported unflagged and last sentence reported with opening: true.
    const singleMarkdown = [openingBefore, "## North Terminal", ...bullets.slice(0, 4)].join(
      "\n\n",
    );
    const envSingle = await setupEnv(singleMarkdown);
    try {
      const prep = structured<DrawnPage>(
        await envSingle.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envSingle.mindId },
        }),
      );
      const introItem = (prep.sentences ?? []).find((s) => s.text === openingBefore);
      if (introItem) {
        await envSingle.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envSingle.mindId,
            task: prep.task ?? "",
            results: [{ n: introItem.n, verdict: "supported", cites: [envSingle.citeEn] }],
          },
        });
      }
      const held = structured<DrawnPage>(
        await envSingle.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envSingle.mindId },
        }),
      );
      const heldSentences = held.sentences ?? [];
      expect(heldSentences.map((s) => s.text)).toEqual(bullets.slice(0, 4));
      retypeParagraph(envSingle.client, openingBefore, openingAfter);
      await envSingle.client.settled();

      const lastN = heldSentences[heldSentences.length - 1]?.n;
      const reported = structured<ReportOut & { changed?: number[] }>(
        await envSingle.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envSingle.mindId,
            task: held.task ?? "",
            results: heldSentences.map((s) => ({
              n: s.n,
              verdict: "supported",
              cites: [envSingle.citeEn],
              ...(s.n === lastN && { opening: true }),
            })),
          },
        }),
      );
      expect(reported.marked).toBe(0);
      expect(reported.changed).toEqual(heldSentences.map((s) => s.n));

      const after = await needsRecheckSentences(
        envSingle.core,
        envSingle.folderId,
        envSingle.mindId,
        envSingle.client,
      );
      for (const text of bullets.slice(0, 4)) {
        expect(after.supported).not.toContain(text);
      }
      const nextDraw = structured<DrawnPage>(
        await envSingle.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envSingle.mindId },
        }),
      );
      for (const text of bullets.slice(0, 4)) {
        expect((nextDraw.sentences ?? []).map((s) => s.text)).toContain(text);
      }
    } finally {
      await envSingle.cleanup();
    }
  });

  // protects=a flag on a "nothing to check" sentence still ties the other results below the same opening lines (#4873); fails_when=applyPlanned only reads opening flags from item.kind === "mark"
  it("ties other sentences when opening: true is set on a nothing-to-check sentence", async () => {
    const openingBefore = "All figures are in thousands of tonnes.";
    const openingAfter = "All figures are in millions of tonnes.";
    const s1 = "Berth 1 handled 450 units in 2025.";
    const s2 = "Berth 2 handled 620 units in 2025.";
    const nonClaim = "Please review these berth numbers carefully.";
    const markdown = [openingBefore, "## North Terminal", s1, s2, nonClaim].join("\n\n");

    const env = await setupEnv(markdown);
    try {
      const drawn = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      const nonClaimReport = structured<ReportOut>(
        await env.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: env.mindId,
            task: drawn.task ?? "",
            results: sentences.map((s) =>
              s.text === nonClaim
                ? { n: s.n, verdict: "nothing to check", opening: true }
                : { n: s.n, verdict: "supported", cites: [env.citeEn] },
            ),
          },
        }),
      );
      expect(nonClaimReport.marked).toBe(sentences.length - 1);

      retypeParagraph(env.client, openingBefore, openingAfter);
      const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
      expect(after.recheckContext).toContain(s1);
      expect(after.recheckContext).toContain(s2);
    } finally {
      await env.cleanup();
    }
  });

  // protects=non-boolean values in `opening` never refuse the whole report, and only true, "true", "yes" (any case, trimmed) and 1 tie opening lines while false/"false"/""/0/null/{} act as omitted (#4873); fails_when=schema rejects malformed opening values or treats {} as truthy
  it("accepts non-boolean opening values on one sentence of four and ties only true/yes/1", async () => {
    const openingBefore = "All figures are in thousands of tonnes.";
    const openingAfter = "All figures are in millions of tonnes.";
    const claims = [
      "Berth 1 handled 450 units in 2025.",
      "Berth 2 handled 620 units in 2025.",
      "Berth 3 handled 710 units in 2025.",
      "Berth 4 handled 840 units in 2025.",
    ];
    const cases: readonly { readonly value: unknown; readonly ties: boolean }[] = [
      { value: true, ties: true },
      { value: "true", ties: true },
      { value: " TRUE ", ties: true },
      { value: "yes", ties: true },
      { value: " Yes ", ties: true },
      { value: 1, ties: true },
      { value: "false", ties: false },
      { value: "", ties: false },
      { value: 0, ties: false },
      { value: null, ties: false },
      { value: {}, ties: false },
    ];

    const markdown = [openingBefore, "## North Terminal", ...claims].join("\n\n");
    const env = await setupEnv(markdown);
    try {
      for (const { value, ties } of cases) {
        // Restore original opening before each case and re-draw all sentences.
        const currentOpening = wordsOf(env.client.blocks.get(0) as Y.XmlElement);
        if (currentOpening !== openingBefore) {
          retypeParagraph(env.client, currentOpening, openingBefore);
          await env.client.settled();
        }
        const drawn = structured<DrawnPage>(
          await env.agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: env.mindId, again: true },
          }),
        );
        const sentences = drawn.sentences ?? [];
        const target = sentences.find((s) => s.text === claims[3]);
        expect(target).toBeDefined();
        const report = structured<ReportOut>(
          await env.agent.callTool({
            name: "report_check",
            arguments: {
              mindId: env.mindId,
              task: drawn.task ?? "",
              results: sentences.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [env.citeEn],
                ...(s.n === target?.n && { opening: value }),
              })),
            },
          }),
        );
        expect(report.marked, `value=${JSON.stringify(value)}`).toBe(sentences.length);

        retypeParagraph(env.client, openingBefore, openingAfter);
        const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
        if (ties) {
          expect(after.recheckContext, `expected tie for ${JSON.stringify(value)}`).toEqual(
            [...claims].sort(),
          );
        } else {
          expect(after.recheckContext, `expected no tie for ${JSON.stringify(value)}`).toEqual([]);
        }
      }
    } finally {
      await env.cleanup();
    }
  });

  // protects=retroactively tying 1,500 earlier untied results doesn't read the Note's marks once per mark (#4873); fails_when=retroactivelyTie calls updateCheck per mark (1,500+ mark reads)
  it("doesn't read the Note's marks once per mark when retroactively tying 1,500 earlier results", async () => {
    const openingBefore = "All figures are in thousands of tonnes.";
    const openingAfter = "All figures are in millions of tonnes.";
    // 150 paragraphs of 10 sentences each = 1,500 sentences, plus 2 final sentences so the last
    // report can compare a 1-sentence unflagged report against a 1-sentence retroactive tie.
    const paragraphs = Array.from({ length: 150 }, (_, p) =>
      Array.from(
        { length: 10 },
        (__, s) => `Berth ${p * 10 + s + 1} handled ${400 + ((p * 10 + s) % 500)} units.`,
      ).join(" "),
    );
    const baselineSentence = "Berth 1501 handled 450 units.";
    const tieSentence = "Berth 1502 handled 460 units.";
    const tailSentence = "Berth 1503 handled 470 units.";
    const markdown = [
      openingBefore,
      "## North Terminal",
      ...paragraphs,
      baselineSentence,
      tieSentence,
      tailSentence,
    ].join("\n\n");

    const env = await setupEnv(markdown);
    try {
      const countRootReads = async (fn: () => Promise<void>): Promise<number> => {
        let reads = 0;
        const orig = Y.XmlFragment.prototype.toArray;
        const spy = vi.spyOn(Y.XmlFragment.prototype, "toArray").mockImplementation(function (
          this: Y.XmlFragment,
        ) {
          if (!(this instanceof Y.XmlElement)) reads += 1;
          return orig.call(this);
        });
        try {
          await fn();
          return reads;
        } finally {
          spy.mockRestore();
        }
      };

      let page = structured<DrawnPage>(
        await env.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: env.mindId },
        }),
      );
      let reportedUnflagged = 0;
      let unflaggedLastReads = 0;
      let tiedLastReads = 0;

      while (page.task && page.sentences && page.sentences.length > 0) {
        const batch = page.sentences;
        const baselineItem = batch.find((s) => s.text === baselineSentence);
        const tieItem = batch.find((s) => s.text === tieSentence);
        const tailItem = batch.find((s) => s.text === tailSentence);
        if (!baselineItem && !tieItem && !tailItem) {
          page = structured<ReportOut>(
            await env.agent.callTool({
              name: "report_check",
              arguments: {
                mindId: env.mindId,
                task: page.task,
                results: batch.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [env.citeEn],
                })),
              },
            }),
          );
          reportedUnflagged += batch.length;
          continue;
        }

        const earlierOnPage = batch.filter(
          (s) => s.text !== baselineSentence && s.text !== tieSentence && s.text !== tailSentence,
        );
        if (earlierOnPage.length > 0) {
          await env.agent.callTool({
            name: "report_check",
            arguments: {
              mindId: env.mindId,
              task: page.task,
              results: earlierOnPage.map((s) => ({
                n: s.n,
                verdict: "supported",
                cites: [env.citeEn],
              })),
            },
          });
          reportedUnflagged += earlierOnPage.length;
        }

        if (baselineItem) {
          unflaggedLastReads = await countRootReads(async () => {
            const res = structured<ReportOut>(
              await env.agent.callTool({
                name: "report_check",
                arguments: {
                  mindId: env.mindId,
                  task: page.task ?? "",
                  results: [
                    {
                      n: baselineItem.n,
                      verdict: "supported",
                      cites: [env.citeEn],
                    },
                  ],
                },
              }),
            );
            expect(res.marked).toBe(1);
            if (!tieItem) page = res;
          });
          reportedUnflagged += 1;
          if (!tieItem) continue;
        }

        expect(reportedUnflagged).toBeGreaterThanOrEqual(1501);
        expect(tieItem).toBeDefined();

        // Report `tieSentence` with `opening: true` while `tailSentence` stays open, retroactively tying 1,501 earlier results.
        tiedLastReads = await countRootReads(async () => {
          const tieReport = structured<ReportOut>(
            await env.agent.callTool({
              name: "report_check",
              arguments: {
                mindId: env.mindId,
                task: page.task ?? "",
                results: [
                  {
                    n: tieItem?.n ?? 1,
                    verdict: "supported",
                    cites: [env.citeEn],
                    opening: true,
                  },
                ],
              },
            }),
          );
          expect(tieReport.marked).toBe(1);
        });
        break;
      }

      // The count takes in the few reads that saving the Note makes meanwhile, in either report.
      expect(unflaggedLastReads).toBeGreaterThan(0);
      expect(tiedLastReads - unflaggedLastReads).toBeLessThan(50);

      retypeParagraph(env.client, openingBefore, openingAfter);
      const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
      expect(after.recheckContext.length).toBe(1502);
    } finally {
      await env.cleanup();
    }
  }, 60_000);

  // protects=when the User deletes the opening lines mid-check and a later report says it needed them, the results reported before and after it are asked for again, in this and other sections (#4873); fails_when=a deleted opening ties nothing because its lines can't be read any more
  it("asks every result again when the opening lines a sentence needed were deleted mid-check", async () => {
    const opening = "All figures are in thousands of tonnes.";
    const lines = [1, 2, 3].map((berth) => `Berth ${berth} handled ${410 + berth} units in 2025.`);
    const [first = "", second = "", third = ""] = lines;
    for (const deletedAfterFirst of [true, false]) {
      const env = await setupEnv(
        ["# Harbour report", opening, "## North", first, second, "## South", third].join("\n\n"),
      );
      try {
        await markIntroOnly(env, opening);
        const drawn = structured<DrawnPage>(
          await env.agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: env.mindId },
          }),
        );
        const numberOf = (text: string) => {
          const found = (drawn.sentences ?? []).find((each) => each.text === text);
          if (!found) throw new Error(`Not drawn: ${text}`);
          return found.n;
        };
        const report = async (text: string, needsOpening: boolean) =>
          structured<ReportOut & { changed?: number[] }>(
            await env.agent.callTool({
              name: "report_check",
              arguments: {
                mindId: env.mindId,
                task: drawn.task ?? "",
                results: [
                  {
                    n: numberOf(text),
                    verdict: "supported",
                    cites: [env.citeEn],
                    ...(needsOpening && { opening: true }),
                  },
                ],
              },
            }),
          );
        const deleteOpening = async () => {
          const block = env.client.blocks
            .toArray()
            .findIndex((each) => each instanceof Y.XmlElement && wordsOf(each) === opening);
          expect(block).toBeGreaterThan(-1);
          env.client.doc.transact(() => env.client.blocks.delete(block, 1));
          await env.client.settled();
        };

        if (!deletedAfterFirst) await deleteOpening();
        expect((await report(first, false)).marked).toBe(1);
        if (deletedAfterFirst) await deleteOpening();
        expect((await report(second, true)).changed).toEqual([numberOf(second)]);
        expect((await report(third, false)).changed).toEqual([numberOf(third)]);

        const after = await needsRecheckSentences(env.core, env.folderId, env.mindId, env.client);
        expect(after.supported).toEqual([]);
        expect(after.recheckContext).toEqual([first]);
      } finally {
        await env.cleanup();
      }
    }
  });

  // protects=four framing guards in openingTie: untied sections stay untied, already-tied live lines refuse unflagged results, deleted opening lines refuse unflagged results when tied, and a file's changed opening is always refused (#4873); fails_when=any of the four guards is removed
  it("guards untied sections, already-tied live lines, deleted opening lines, and file checks", async () => {
    // 1. Tying results of # North never ties results of # South (which nobody flagged).
    const northOpening = "North figures are in thousands of tonnes.";
    const southOpening = "South figures are in thousands of tonnes.";
    const northClaim = "North berth 1 handled 450 units in 2025.";
    const southClaim = "South berth 1 handled 310 units in 2025.";
    const twoSectionMd = [
      "# North",
      northOpening,
      "## North Berths",
      northClaim,
      "# South",
      southOpening,
      "## South Berths",
      southClaim,
    ].join("\n\n");
    const envSections = await setupEnv(twoSectionMd);
    try {
      const drawn = structured<DrawnPage>(
        await envSections.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envSections.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      // Report South first (untied), then North with opening: true (triggering retroactive tie check).
      const southItems = sentences.filter((s) => s.text !== northClaim);
      const northItem = sentences.find((s) => s.text === northClaim);
      expect(northItem).toBeDefined();
      await envSections.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: envSections.mindId,
          task: drawn.task ?? "",
          results: southItems.map((s) => ({
            n: s.n,
            verdict: "supported",
            cites: [envSections.citeEn],
          })),
        },
      });
      await envSections.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: envSections.mindId,
          task: drawn.task ?? "",
          results: [
            {
              n: northItem?.n ?? 1,
              verdict: "supported",
              cites: [envSections.citeEn],
              opening: true,
            },
          ],
        },
      });

      retypeParagraph(envSections.client, southOpening, "South figures are in millions of tonnes.");
      const afterSouthEdit = await needsRecheckSentences(
        envSections.core,
        envSections.folderId,
        envSections.mindId,
        envSections.client,
      );
      expect(afterSouthEdit.recheckContext).toEqual([]);
      expect(afterSouthEdit.supported).toContain(southClaim);

      retypeParagraph(envSections.client, northOpening, "North figures are in millions of tonnes.");
      const afterNorthEdit = await needsRecheckSentences(
        envSections.core,
        envSections.folderId,
        envSections.mindId,
        envSections.client,
      );
      expect(afterNorthEdit.recheckContext).toEqual([northClaim]);
    } finally {
      await envSections.cleanup();
    }

    // 2. Accepting an unflagged result when its live opening lines are already tied is refused.
    const opening = "All figures are in thousands of tonnes.";
    const s1 = "Berth 1 handled 450 units in 2025.";
    const s2 = "Berth 2 handled 620 units in 2025.";
    const envTied = await setupEnv([opening, "## Berths", s1, s2].join("\n\n"));
    try {
      await markIntroOnly(envTied, opening);
      const drawn = structured<DrawnPage>(
        await envTied.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envTied.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      expect(sentences.map((s) => s.text)).toEqual([s1, s2]);
      const item1 = sentences.find((s) => s.text === s1);
      const item2 = sentences.find((s) => s.text === s2);
      expect(item1).toBeDefined();
      expect(item2).toBeDefined();
      // Report s1 with opening: true so the live opening scope is now tied.
      const r1 = structured<ReportOut>(
        await envTied.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envTied.mindId,
            task: drawn.task ?? "",
            results: [
              {
                n: item1?.n ?? 1,
                verdict: "supported",
                cites: [envTied.citeEn],
                opening: true,
              },
            ],
          },
        }),
      );
      expect(r1.marked).toBe(1);

      // Edit the tied opening while s2 is still held in the same task, then report s2 UNFLAGGED.
      retypeParagraph(envTied.client, opening, "All figures are in millions of tonnes.");
      await envTied.client.settled();
      const r2 = structured<ReportOut & { changed?: number[] }>(
        await envTied.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envTied.mindId,
            task: drawn.task ?? "",
            results: [{ n: item2?.n ?? 2, verdict: "supported", cites: [envTied.citeEn] }],
          },
        }),
      );
      expect(r2.marked).toBe(0);
      expect(r2.changed).toEqual([item2?.n]);
    } finally {
      await envTied.cleanup();
    }

    // 3. Accepting an unflagged result when the tied opening lines were deleted is refused.
    const envDeleted = await setupEnv([opening, "## Berths", s1, s2].join("\n\n"));
    try {
      await markIntroOnly(envDeleted, opening);
      const drawn = structured<DrawnPage>(
        await envDeleted.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envDeleted.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      expect(sentences.map((s) => s.text)).toEqual([s1, s2]);
      const item1 = sentences.find((s) => s.text === s1);
      const item2 = sentences.find((s) => s.text === s2);
      expect(item1).toBeDefined();
      expect(item2).toBeDefined();
      await envDeleted.agent.callTool({
        name: "report_check",
        arguments: {
          mindId: envDeleted.mindId,
          task: drawn.task ?? "",
          results: [
            {
              n: item1?.n ?? 1,
              verdict: "supported",
              cites: [envDeleted.citeEn],
              opening: true,
            },
          ],
        },
      });

      // Delete the opening paragraph completely while s2 is still held, then report s2 UNFLAGGED.
      envDeleted.client.doc.transact(() => {
        envDeleted.client.blocks.delete(0, 1);
      });
      await envDeleted.client.settled();
      const r2 = structured<ReportOut & { changed?: number[] }>(
        await envDeleted.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envDeleted.mindId,
            task: drawn.task ?? "",
            results: [{ n: item2?.n ?? 2, verdict: "supported", cites: [envDeleted.citeEn] }],
          },
        }),
      );
      expect(r2.marked).toBe(0);
      expect(r2.changed).toEqual([item2?.n]);
    } finally {
      await envDeleted.cleanup();
    }

    // 4. Accepting a file check's changed opening line (even unflagged) is always refused.
    const envFile = await setupEnv([opening, "## Berths", s1].join("\n\n"));
    try {
      const pages: Record<string, number> = {};
      for (const child of envFile.client.blocks.toArray()) {
        if (child instanceof Y.XmlElement) {
          const blockId = child.getAttribute("id");
          if (typeof blockId === "string" && blockId !== "") pages[blockId] = 1;
        }
      }
      envFile.client.doc.transact(() => {
        writeVerification(envFile.client.doc.getMap(MIND_SETTINGS_FIELD), {
          documentId: "verified-file-opening-test",
          documentName: "Harbour.docx",
          pages,
          claims: null,
          comments: false,
        });
      });
      await envFile.client.settled();

      await markIntroOnly(envFile, opening);
      const drawn = structured<DrawnPage>(
        await envFile.agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: envFile.mindId },
        }),
      );
      const sentences = drawn.sentences ?? [];
      const claimItem = sentences.find((s) => s.text === s1);
      expect(claimItem).toBeDefined();

      retypeParagraph(envFile.client, opening, "All figures are in millions of tonnes.");
      await envFile.client.settled();
      const report = structured<ReportOut & { changed?: number[] }>(
        await envFile.agent.callTool({
          name: "report_check",
          arguments: {
            mindId: envFile.mindId,
            task: drawn.task ?? "",
            results: [{ n: claimItem?.n ?? 1, verdict: "supported", cites: [envFile.citeEn] }],
          },
        }),
      );
      expect(report.marked).toBe(0);
      expect(report.changed).toEqual([claimItem?.n]);
    } finally {
      await envFile.cleanup();
    }
  });
});
