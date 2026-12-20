/**
 * Help during a live call (`askMeetingQuestion`): reading pages and around passages with
 * `read_document`, keeping a Note's existing Citations written by id, and checking quoted words
 * against sheet title rows, Document names, page-break run-ons and closest wording.
 */
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import type { ConversationAnswer, Core } from "../../src/core";
import { answerEnded, shownPassages } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";
import { transcribingCore } from "../helpers/transcription";

async function setUp(
  model: MockLanguageModelV4,
  files: readonly { name: string; contents: string | Uint8Array }[],
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const { core } = await transcribingCore(dataDir, { model });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const paths = await Promise.all(
    files.map((file) => writeSourceFile(sources, file.name, file.contents)),
  );
  const documents = await addAndProcess(core, paths);
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  return { core, documents, meeting };
}

async function askInCall(core: Core, meetingId: string, text: string): Promise<ConversationAnswer> {
  const result = await core.askMeetingQuestion({ meetingId, text });
  if (!result.asked) throw new Error("Not asked.");
  expect((await answerEnded(core, result.answerId)).event).toBe("finished");
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((m) => m.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return answer;
}

const promptText = (call: ModelCall) =>
  call.options.prompt
    .filter((m) => m.role === "user")
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : m.content.map((p) => ("text" in p ? p.text : "")).join(""),
    )
    .join("\n");

describe("Call help: read_document, kept Citation ids, and quoted words", {
  timeout: 60_000,
}, () => {
  test("read_document reads opening, page ranges capped at 3, around a passage, rejects unknown doc and bad pages, and enforces 3-read limit", async () => {
    const readResults: string[] = [];
    const pageLines = (title: string, label: string) => [
      title,
      ...Array.from(
        { length: 45 },
        (_, i) => `${label} paragraph ${i + 1} with operational harbour records and berth logs.`,
      ),
    ];
    const pdf = buildPdf([
      { lines: pageLines("Page one opening text about harbour schedules.", "One") },
      { lines: pageLines("Page two details about north pier maintenance.", "Two") },
      { lines: pageLines("Page three details about south pier lighting.", "Three") },
      { lines: pageLines("Page four details about west berth dredging.", "Four") },
      { lines: pageLines("Page five details about east berth cranes.", "Five") },
      { lines: pageLines("Page six details about outer harbour beacon.", "Six") },
    ]);
    let step = 0;
    const model = scriptedModel((call) => {
      const reads = call.results.filter((r) => r.tool === "read_document");
      if (reads.length > readResults.length) {
        for (const r of reads.slice(readResults.length)) readResults.push(r.text);
      }
      step++;
      if (step === 1) {
        return {
          calls: [
            { tool: "read_document", input: { document: "Missing.pdf" } },
            { tool: "read_document", input: { document: "Harbour.pdf", pages: "bad" } },
            { tool: "read_document", input: { document: "Harbour.pdf" } },
          ],
        };
      }
      if (step === 2) {
        const opening = shownPassages(readResults.at(-1) ?? "")[0];
        return {
          calls: [
            { tool: "read_document", input: { document: "Harbour.pdf", pages: "2-6" } },
            {
              tool: "read_document",
              input: {
                document: "Harbour.pdf",
                passage: opening?.id ?? "P1",
                before: 0,
                after: 1,
              },
            },
          ],
        };
      }
      if (step === 3) {
        return {
          calls: [{ tool: "read_document", input: { document: "Harbour.pdf", pages: "5" } }],
        };
      }
      return { text: "Harbour schedules are on page one." };
    });
    const { core, meeting } = await setUp(model, [{ name: "Harbour.pdf", contents: pdf }]);

    await askInCall(core, meeting.id, "Check the harbour manual.");

    expect(readResults[0]).toContain("No Document to read is called");
    expect(readResults[1]).toContain('Pages must be one page or a range, such as "16" or "15-17"');
    expect(readResults[2]).toContain("Page one opening text");
    expect(readResults[3]).toContain("Only the first 3 requested pages are shown.");
    expect(readResults[3]).toContain("Page four details");
    expect(readResults[3]).not.toContain("Page six details");
    expect(readResults[4]).toContain("Page one opening text");
    expect(readResults[5]).toContain("reached its 3-read limit");
    core.close();
  });

  test("citeWrittenIds turns a Note's existing Citation id written in text into a kept Citation", async () => {
    const SPRING = "Spring tides happen at new moon and at full moon.";
    const seenIds: string[] = [];
    const model = scriptedModel((call) => {
      for (const m of promptText(call).matchAll(/· (C\d+)\]/g)) {
        if (m[1] && !seenIds.includes(m[1])) seenIds.push(m[1]);
      }
      const [kept, dropped] = seenIds;
      return {
        text: `Spring tides occur at new and full moon [Notes, § Tides · ${kept ?? "C1"}] and more [Notes, § Tides · ${dropped ?? "C2"}].`,
      };
    });
    const { core, documents, meeting } = await setUp(model, [
      { name: "Notes.md", contents: `# Tides\n\n${SPRING}\n` },
    ]);
    const [doc] = documents;
    if (!doc) throw new Error("Missing doc.");
    const found = await core.searchPassages("spring tides", { mode: "keyword" });
    const passageId = found.find((p) => p.documentId === doc.id)?.passageId;
    if (!passageId) throw new Error("Missing passageId.");
    const client = await connectToMind(core, meeting.mindId);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Tide note " },
          {
            type: "citation",
            attrs: {
              passageId,
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: { kind: "section", heading: "Tides" },
              quote: SPRING,
              check: "found",
              checkReason: null,
            },
          },
          { type: "text", text: " and unkept " },
          {
            type: "citation",
            attrs: {
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: { kind: "section", heading: "Tides" },
              quote: SPRING,
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();

    const answer = await askInCall(core, meeting.id, "Remind me when spring tides happen.");

    expect(seenIds).toHaveLength(2);
    expect(answer.text).toContain("[^1]");
    expect(answer.text).toContain("(source couldn’t be kept)");
    expect(answer.text).not.toContain(seenIds[0] ?? "C1");
    expect(answer.citations).toEqual([
      expect.objectContaining({
        marker: 1,
        documentId: doc.id,
        quote: SPRING,
        check: "found",
      }),
    ]);
    core.close();
  });

  test("quoted words accept sheet title rows, Document names, and next-page run-ons, and report closest wording for mismatches", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => `Store ${i + 1},Widget,${100 + i}`).join(
      "\n",
    );
    const sheet = [
      "Quarterly Store Audit Summary",
      "Audit figure 1 234 567 890",
      "Store,Item,Units",
      rows,
      "Harbour Branch,Lantern,987",
    ].join("\n");
    const pdf = buildPdf([
      {
        lines: [
          "During the third quarter operational review across all regional terminals,",
          "training coverage reached ninety-eight percent across every active site",
          "and the compliance committee recorded full attendance across every supervisor before the board",
        ],
      },
      {
        lines: [
          "approved the renewal without any further conditions for the coming year.",
          "Inspectors completed every scheduled visit on time.",
        ],
      },
    ]);
    const model = scriptedModel((call) => {
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searches.length < 2) {
        return {
          calls: [
            {
              tool: "search_documents",
              input: {
                query: searches.length === 0 ? "Harbour Branch Lantern" : "training coverage",
              },
            },
          ],
        };
      }
      if (!call.results.some((r) => r.tool === "cite")) {
        const all = searches.flatMap((s) => shownPassages(s.text));
        const csvPassage = all.find((p) => p.text.includes("Harbour Branch"));
        const pdfPassage = all.find((p) => p.text.includes("training coverage"));
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  { marker: 1, passage: csvPassage?.id, quote: "Harbour Branch\tLantern\t987" },
                  { marker: 2, passage: csvPassage?.id, quote: "Harbour Branch\tLantern\t987" },
                  {
                    marker: 3,
                    passage: pdfPassage?.id,
                    location: "p. 1",
                    quote:
                      "training coverage reached ninety-eight percent across every active site",
                  },
                  {
                    marker: 4,
                    passage: pdfPassage?.id,
                    location: "p. 1",
                    quote:
                      "training coverage reached ninety-eight percent across every active site",
                  },
                  {
                    marker: 5,
                    passage: pdfPassage?.id,
                    location: "p. 1",
                    quote:
                      "training coverage reached ninety-eight percent across every active site",
                  },
                ],
              },
            },
          ],
        };
      }
      return {
        text: [
          'The table is titled "Quarterly Store Audit Summary" [^1].',
          'It reports "Audit figure 1 234 567 890" for the branch [^2].',
          'The review records "before the board approved the renewal" [^3].',
          'It claims "training coverage reached forty-two percent across every active site" [^4].',
          'This comes from "Annual Site Safety Report: 2026" [^5].',
        ].join("\n\n"),
      };
    });
    const { core, meeting } = await setUp(model, [
      { name: "Audit.csv", contents: sheet },
      { name: "Annual Site Safety Report 2026.pdf", contents: pdf },
    ]);

    const answer = await askInCall(core, meeting.id, "Check the audit and safety report.");
    const byMarker = (m: number) => answer.citations.find((c) => c.marker === m);

    // Title row above header passes via titleRowsOf + titledBy.
    expect(byMarker(1)?.check).toBe("found");
    // Figure row above header is excluded by titleRowsOf -> quoted-words-not-on-pages.
    expect(byMarker(2)).toMatchObject({
      check: "not-found",
      checkReason: "quoted-words-not-on-pages",
    });
    // Quote running onto page 2 (nextPageRunOn) passes.
    expect(byMarker(3)?.check).toBe("found");
    // Mismatched quoted words fail and report truncated closest sentence pieces (shownSentence + pieces + closestWords).
    expect(byMarker(4)).toMatchObject({
      check: "not-found",
      checkReason: "quoted-words-not-on-pages",
    });
    const failed = byMarker(4)?.quotedWords;
    if (!failed || !("closest" in failed)) throw new Error("Expected quotedWords with closest.");
    expect(failed.answer.some((p) => p.found)).toBe(true);
    expect(failed.closest?.some((p) => p.found)).toBe(true);
    expect(failed.closest?.some((p) => !p.found)).toBe(true);
    expect(failed.closest?.some((p) => p.text.includes("…"))).toBe(true);
    // Document name (isNameOf + quotedWordsVerdict + applyQuotedWords) records `{ name }`.
    expect(byMarker(5)?.check).toBe("found");
    expect(byMarker(5)?.quotedWords).toEqual({ name: "Annual Site Safety Report: 2026" });
    core.close();
  });

  test("nearestPlace picks the closer of two cited Passages and offers documentWording when quotation marks differ", async () => {
    const quote = "the vendor’s “soft weight” rule applies to 4 orders";
    const model = scriptedModel((call) => {
      const searches = call.results.filter((r) => r.tool === "search_documents");
      if (searches.length < 2) {
        return {
          calls: [
            {
              tool: "search_documents",
              input: {
                query: searches.length === 0 ? "harbour mooring rules" : "soft weight rule",
              },
            },
          ],
        };
      }
      if (!call.results.some((r) => r.tool === "cite")) {
        const all = searches.flatMap((s) => shownPassages(s.text));
        const unrelated = all.find((p) => p.text.includes("Harbour mooring"));
        const close = all.find((p) => p.text.includes("soft weight"));
        return {
          calls: [
            {
              tool: "cite",
              input: {
                citations: [
                  { marker: 1, passage: unrelated?.id, quote: "Harbour mooring rules apply." },
                  { marker: 2, passage: close?.id, quote },
                ],
              },
            },
          ],
        };
      }
      return {
        text: "The policy says “the vendor’s ‘soft weight’ rule applies to 4 orders” [^1][^2].",
      };
    });
    const { core, meeting } = await setUp(model, [
      { name: "Mooring.md", contents: "Harbour mooring rules apply.\n" },
      {
        name: "Policy.md",
        contents: "# Policy\n\nSection 4: the vendor’s “soft weight” rule applies to 4 orders.\n",
      },
    ]);

    const answer = await askInCall(core, meeting.id, "What rule applies to orders?");
    const c2 = answer.citations.find((c) => c.marker === 2);
    expect(c2).toMatchObject({ check: "not-found", checkReason: "quoted-words-not-on-pages" });
    expect(c2?.quotedWords).toMatchObject({
      documentWording: "the vendor’s “soft weight” rule applies to 4 orders",
    });
    core.close();
  });
});
