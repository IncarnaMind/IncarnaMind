/**
 * A check mark's reason reaches a connected program only when every Document it was judged from is
 * known and in the program's reach, also once one of them was deleted; the User's own record always
 * shows it (#4080).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { ClaimCheckAttributes, Document } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { translatorFor } from "../../src/core/checkRecord/labels";
import { readRecord } from "../../src/core/checkRecord/read";
import { checkReadOf } from "../../src/shared/checkRead";
import { pendingPart } from "../../src/shared/claimParts";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const CHECKED = "2026-10-15T14:20:00.000Z";
const QUOTE_A = "Port A logged 412 sailings.";

const text = (value: string, ...marks: { type: string; attrs?: object }[]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks }),
});
const paragraph = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  attrs: { id: randomUUID() },
  content,
});

/** A Contradicted mark carried from an answer, quoting `seen`, with its reason as `says`. */
function carried(
  sentence: string,
  says: string,
  seen: Document,
  extra: Partial<ClaimCheckAttributes> = {},
): JSONContent {
  const attrs: ClaimCheckAttributes = {
    id: randomUUID(),
    request: "",
    action: "check-against-documents",
    state: "contradicted",
    reason: null,
    detail: null,
    providerId: null,
    modelId: null,
    text: sentence,
    evidence: {
      passageId: "passage-a",
      documentId: seen.id,
      documentName: seen.name,
      contentHash: seen.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: QUOTE_A,
      check: "found",
      checkReason: null,
    },
    says,
    unsupported: null,
    calculation: null,
    citedCaseUnchecked: false,
    citedCaseFound: false,
    scope: { folderId: null, widened: false },
    versions: [{ documentId: seen.id, contentHash: seen.contentHash }],
    excluded: [],
    checkedAt: CHECKED,
    fromAnswer: "older-answer-id",
    ...extra,
  };
  return paragraph(text(sentence, { type: "claimCheck", attrs }));
}

interface Shown {
  readonly sentence: string;
  readonly says: string | null;
}

async function world() {
  const { core } = await startAgentsCore(checkingModel({}));
  const out = await createTempDataFolder();
  await core.setOutputLocation(out);
  const sources = await createTempDataFolder();
  const fileA = await writeSourceFile(sources, "Open A.md", `# Open A\n\n${QUOTE_A}`);
  const fileB = await writeSourceFile(
    sources,
    "Ledger B.md",
    "# Ledger B\n\nHarbour B logged 991 sailings.",
  );
  const [openA, ledgerB] = await addAndProcess(core, [fileA, fileB]);
  if (!openA || !ledgerB) throw new Error("Expected Open A and Ledger B");
  const open = await core.createLibraryGroup({ name: "Open", description: "" });
  const other = await core.createLibraryGroup({ name: "Other", description: "" });
  await core.assignDocumentGroup(openA.id, open.id);
  await core.assignDocumentGroup(ledgerB.id, other.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [open.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const created = (await agent.callTool({
    name: "create_mind",
    arguments: { title: "Withheld reasons", folderId: open.id, markdown: "Seed." },
  })) as { structuredContent?: { mindId?: string } };
  const mindId = created.structuredContent?.mindId;
  if (!mindId) throw new Error("Expected mindId");
  const client = await connectToMind(core, mindId);

  const checkMind = async () => {
    const result = (await agent.callTool({ name: "check_mind", arguments: { mindId } })) as {
      isError?: boolean;
      structuredContent?: { claims?: { sentence: string; says: string | null }[] };
    };
    expect(result.isError ?? false).toBe(false);
    return result.structuredContent;
  };
  /** What the program reads in check_mind, sentence by sentence. */
  const programSees = async (): Promise<Shown[]> =>
    ((await checkMind())?.claims ?? []).map(({ sentence, says }) => ({
      sentence,
      says,
    }));
  /** The User's own check record, as its CSV reads. */
  const userRecord = async (): Promise<string> => {
    const saved = await core.saveCheckRecord(mindId);
    if (saved.status !== "saved") throw new Error(`Not saved: ${saved.status}`);
    return readFileSync(join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`), "utf8");
  };
  const close = async () => {
    client.doc.destroy();
    await agent.close();
  };
  return { core, openA, ledgerB, open, client, programSees, userRecord, close };
}

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

describe("check reasons a connected program may not see (#4080)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("an older mark with no recorded reading stays withheld after the Document out of reach is deleted", async () => {
    const w = await world();
    try {
      const unknownSentence = "Harbour traffic doubled in spring.";
      const unknownReason = "UNKNOWN-READING-991 from an older answer.";
      const knownSentence = "Port A ran every week.";
      const knownReason = "KNOWN-READING-412 from Open A alone.";
      writeMind(w.client, [
        carried(unknownSentence, unknownReason, w.openA),
        carried(knownSentence, knownReason, w.openA, { readBeyondEvidence: [w.openA.id] }),
      ]);
      await w.client.settled();

      const before = await w.programSees();
      expect(before.find((s) => s.sentence === unknownSentence)?.says).toBe(QUOTE_A);
      expect(before.find((s) => s.sentence === knownSentence)?.says).toBe(knownReason);

      await w.core.deleteDocument(w.ledgerB.id);
      const after = await w.programSees();
      expect(after.find((s) => s.sentence === unknownSentence)?.says).toBe(QUOTE_A);
      expect(after.find((s) => s.sentence === knownSentence)?.says).toBe(knownReason);

      const own = await w.userRecord();
      expect(own).toContain(unknownReason);
      expect(own).toContain(knownReason);
    } finally {
      await w.close();
    }
  });

  test("a check's reads are one set for every connection that presents its grant", async () => {
    const SPRING = "Spring tides come twice in every month.";
    const reason = "LEDGER-READ-991: the ledger gives another count.";
    const act = async (request: Parameters<OwnAiRunner["run"]>[0]) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      // One connection reads the ledger and cites nothing from it.
      const reader: Agent = await connectLegacyAgent(request.server);
      const read = structured<{ passages: { text: string }[] }>(
        await reader.callTool({ name: "search", arguments: { query: "ledger sailings" } }),
      );
      expect(read.passages.some((each) => each.text.includes("991"))).toBe(true);
      await reader.close();
      // Another, on the same grant, reports with only the tide table cited.
      const reporter: Agent = await connectLegacyAgent(request.server);
      const given = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await reporter.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await reporter.callTool({ name: "search", arguments: { query: "spring tides" } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await reporter.callTool({
          name: "cite",
          arguments: {
            citations: passages.map(({ passageId }) => ({
              passageId,
              quote: "Spring tides happen twice a month",
            })),
          },
        }),
      );
      structured(
        await reporter.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: given.task,
            results: given.sentences.map(({ n, text }) =>
              text === SPRING
                ? {
                    n,
                    verdict: "contradicted",
                    cites: [citations.find((each) => each.cite !== null)?.cite ?? ""],
                    explanation: reason,
                  }
                : { n, verdict: "nothing to check" },
            ),
          },
        }),
      );
      await reporter.close();
      return { kind: "finished" as const, reply: "" };
    };
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      purge: async () => true,
      choosesModes: (client: string) => client === "claude-code",
      status: async () => ({ kind: "ready" }),
      async run(request) {
        request.started?.();
        return act(request);
      },
    };
    const { core } = await startAgentsCore(checkingModel({}), { ownAi }, { modelSetUp: false });
    const sources = await createTempDataFolder();
    const [tides, ledger] = await addAndProcess(core, [
      await writeSourceFile(
        sources,
        "Tides.md",
        "# Tides\n\nSpring tides happen twice a month, at new moon and full moon.",
      ),
      await writeSourceFile(sources, "Ledger.md", "# Ledger\n\nThe ledger logs 991 sailings."),
    ]);
    if (!tides || !ledger) throw new Error("Expected Tides and the ledger");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
    const other = await core.createLibraryGroup({ name: "Other", description: "" });
    await core.assignDocumentGroup(tides.id, coast.id);
    await core.assignDocumentGroup(ledger.id, coast.id);
    await core.setAgentsEnabled(true);
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const writer = await connectLegacyAgent(claude.launch);
    const mind = structured<{ mindId: string }>(
      await writer.callTool({
        name: "create_mind",
        arguments: { title: "Tide notes", folderId: coast.id, markdown: SPRING },
      }),
    );
    await writer.close();
    const client = await connectToMind(core, mind.mindId);
    let standing: Agent | null = null;
    try {
      await client.settled();
      const ends: OwnAiCheckEnd[] = [];
      core.on("agents.ownCheck", (end) => ends.push(end));
      await core.checkWithOwnAi(mind.mindId);
      await vi.waitFor(() => expect(ends).toHaveLength(1), { timeout: 30_000 });
      await client.settled();
      const [mark] = markedSentences(client.blocks);
      expect(mark?.check.state).toBe("contradicted");
      const reads = checkReadOf(client.doc, mark?.check.request ?? "");
      expect(reads === null || reads.includes(ledger.id)).toBe(true);

      // The ledger leaves the program's reach: the reason it may rest on is withheld.
      await core.assignDocumentGroup(ledger.id, other.id);
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      standing = await connectLegacyAgent(claude.launch);
      const seen = structured<{ claims: { sentence: string; says: string | null }[] }>(
        await standing.callTool({ name: "check_mind", arguments: { mindId: mind.mindId } }),
      );
      expect(seen.claims.find((each) => each.sentence === SPRING)?.says).not.toBe(reason);
    } finally {
      client.doc.destroy();
      await standing?.close();
    }
  }, 60_000);

  test("a reason shown on evidence named only by its bytes counts that Document as read, or its reading as unknown", async () => {
    const w = await world();
    try {
      const sentence = "Harbour B logged 500 sailings.";
      const lost = "Harbour C logged 500 sailings.";
      const beside = "Harbour D logged 500 sailings.";
      const noIdSentence = "Harbour E logged 500 sailings.";
      const noIdLost = "Harbour F logged 500 sailings.";
      const supporting = (contentHash: string) => ({
        passageId: "passage-d",
        documentId: "",
        documentName: w.ledgerB.name,
        contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Harbour D logged 991 sailings.",
        check: "found" as const,
        checkReason: null,
      });
      const noId = (sentenceText: string, contentHash: string) => ({
        fromAnswer: undefined,
        readBeyondEvidence: [],
        parts: [
          {
            ...pendingPart({ span: { start: 0, end: sentenceText.length }, kind: "fact" }),
            verdict: "contradicted" as const,
            evidence: [{ ...supporting(w.openA.contentHash), documentId: w.openA.id }],
            versions: [{ documentId: w.openA.id, contentHash: w.openA.contentHash }],
            coverage: {
              unit: "harbours",
              quantifier: "all" as const,
              complete: true,
              members: [],
              // As an older stored Citation may hold it: no id at all, only its bytes.
              domainEvidence: [
                { ...supporting(contentHash), documentId: null as unknown as string },
              ],
            },
          },
        ],
      });
      writeMind(w.client, [
        carried(sentence, "HASH-ONLY: the ledger logs 991.", w.ledgerB, {
          fromAnswer: undefined,
          readBeyondEvidence: [],
          versions: [{ documentId: w.openA.id, contentHash: w.openA.contentHash }],
          evidence: {
            passageId: "passage-b",
            documentId: "",
            documentName: w.ledgerB.name,
            contentHash: w.ledgerB.contentHash,
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "Harbour B logged 991 sailings.",
            check: "found",
            checkReason: null,
          },
        }),
        carried(lost, "GONE: a ledger no longer in the Library.", w.ledgerB, {
          fromAnswer: undefined,
          readBeyondEvidence: [],
          versions: [{ documentId: w.openA.id, contentHash: w.openA.contentHash }],
          evidence: {
            passageId: "passage-c",
            documentId: "",
            documentName: "Old ledger",
            contentHash: "no-document-has-these-bytes",
            pageFrom: 1,
            pageTo: 1,
            location: null,
            quote: "Harbour C logged 991 sailings.",
            check: "found",
            checkReason: null,
          },
        }),
        carried(beside, "BESIDE: the ledger logs 991 too.", w.openA, {
          fromAnswer: undefined,
          readBeyondEvidence: [],
          replaced: [supporting(w.ledgerB.contentHash)],
        }),
        carried(
          noIdSentence,
          "NO-ID: the ledger logs 991.",
          w.openA,
          noId(noIdSentence, w.ledgerB.contentHash),
        ),
        carried(
          noIdLost,
          "NO-ID: an old ledger logs 991.",
          w.openA,
          noId(noIdLost, "no-document-has-these-bytes"),
        ),
      ]);
      await w.client.settled();
      const record = readRecord({
        fragment: w.client.blocks,
        language: "en",
        documents: await w.core.listDocuments(),
        kept: [],
        folderId: w.open.id,
        title: "Hash only",
        t: translatorFor("en"),
        model: () => null,
        readQuote: (attrs) => attrs.quote ?? null,
        personId: null,
        reach: new Set([w.openA.id, w.ledgerB.id]),
        keptInside: () => null,
      });
      const row = (text: string) => record.sentences.find((each) => each.text === text);
      expect(row(sentence)?.readDocumentIds).toContain(w.ledgerB.id);
      expect(row(lost)?.readSetUnknown).toBe(true);
      expect(row(beside)?.readDocumentIds).toContain(w.ledgerB.id);
      expect(row(noIdSentence)?.readDocumentIds).toContain(w.ledgerB.id);
      expect(row(noIdLost)?.readSetUnknown).toBe(true);
    } finally {
      await w.close();
    }
  });
});
