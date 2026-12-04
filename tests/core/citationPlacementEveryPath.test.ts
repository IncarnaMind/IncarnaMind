/**
 * Every path by which an AI's Markdown or an Answer's Citations enter a Note puts Citations before
 * each sentence's full stop, closes up gaps between adjacent Citations and before punctuation,
 * preserves distinct quotes on the same page, drops strictly covered repeats before or after the
 * stop, and preserves the Check's per-sentence Citation set.
 */
import { getSchema } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  CITATION_NODE,
  type Citation,
  CLAIM_CHECK_MARK,
  type MarkedCitation,
  MIND_CONTENT_FIELD,
  type NoteCitation,
} from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { replyBlocksToInsert } from "../../src/renderer/src/replyDoc";
import { answerBlocks, pageBlocks, withAnswerChecks } from "../../src/shared/answerBlocks";
import { citedAttributesCover } from "../../src/shared/citationStop";
import { replyBlocks } from "../../src/shared/replyBlocks";
import { comparableSentence, INLINE_NODE, sentenceSpans } from "../../src/shared/sentences";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { askAssistant, changesIn } from "../helpers/assistant";
import { checkingModel } from "../helpers/checks";
import { setUpWithDocuments, shownPassages } from "../helpers/citations";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { wholeParagraph } from "../helpers/editing";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, resolveChanges, writeMind } from "../helpers/minds";
import { judgesNothing, type ModelCall, scriptedModel } from "../helpers/models";
import { buildPdf } from "../helpers/pdf";

const DOC_A = [
  "# Harbour Report",
  "",
  "Loading freight vans delays the 07:40 crossing by fourteen minutes.",
  "",
  "Ticket prices rose to $10 per passenger in May.",
  "",
  "A second ramp at Kestrel Bay opens in 2029.",
].join("\n");

const DOC_B = [
  "# Pier Audit",
  "",
  "Commuters miss the 08:15 rail connection when departures slip.",
].join("\n");

const Q_A1 = "Loading freight vans delays the 07:40 crossing by fourteen minutes";
const Q_A2 = "Ticket prices rose to $10 per passenger in May";
const Q_A3 = "A second ramp at Kestrel Bay opens in 2029";
const Q_B1 = "Commuters miss the 08:15 rail connection when departures slip";
const ALL_QUOTES = [Q_A1, Q_A2, Q_A3, Q_B1] as const;

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

/** Renders every non-title text block (paragraphs and list items) as one line with [1]..[4]. */
function readLines(doc: ProseMirrorNode): string[] {
  const lines: string[] = [];
  const visit = (node: ProseMirrorNode) => {
    if (node.isTextblock) {
      let line = "";
      node.forEach((child) => {
        if (child.type.name === CITATION_NODE) {
          const idx = ALL_QUOTES.indexOf(child.attrs.quote as (typeof ALL_QUOTES)[number]);
          line += `[${idx >= 0 ? idx + 1 : "?"}]`;
        } else {
          line += child.text ?? "";
        }
      });
      lines.push(line);
      return;
    }
    node.forEach((child) => {
      visit(child);
    });
  };
  doc.forEach((block, _offset, index) => {
    if (index === 0 && block.type.name === "heading") return;
    visit(block);
  });
  return lines;
}

/** Reads every sentence and its Citations from a Note's textblocks via `sentenceSpans` (as the Check does). */
function sentencesOfDoc(doc: ProseMirrorNode) {
  const out: { sentence: string; quotes: string[] }[] = [];
  const visit = (node: ProseMirrorNode) => {
    if (node.isTextblock) {
      const attrsAt: (Record<string, unknown> | null)[] = [];
      let text = "";
      node.forEach((child) => {
        if (child.isText) {
          for (const ch of child.text ?? "") {
            attrsAt.push(null);
            text += ch;
          }
        } else {
          attrsAt.push(
            child.type.name === CITATION_NODE ? (child.attrs as Record<string, unknown>) : null,
          );
          text += child.type.name === "hardBreak" ? "\n" : INLINE_NODE;
        }
      });
      for (const span of sentenceSpans(text)) {
        const quotes = attrsAt
          .slice(span.from, span.to)
          .filter((a): a is Record<string, unknown> => a !== null)
          .map((a) => String(a.quote ?? ""));
        out.push({ sentence: comparableSentence(text.slice(span.from, span.to)), quotes });
      }
      return;
    }
    node.forEach((child) => {
      visit(child);
    });
  };
  doc.forEach((block, _offset, index) => {
    if (index === 0 && block.type.name === "heading") return;
    visit(block);
  });
  return out;
}

const HAS_CITATION_AFTER_STOP = /[.!?。！？…]["'”’)）\]】」』]*\s*\[\d+\]/u;
const HAS_SPACE_BETWEEN_CITATIONS = /\[\d+\][ \t]+\[\d+\]/u;
const HAS_SPACE_BEFORE_STOP = /\[\d+\][ \t]+[.!?。！？]/u;

function assertCleanLines(lines: readonly string[], label: string) {
  for (const line of lines) {
    expect(line, `${label}: citation after stop in "${line}"`).not.toMatch(HAS_CITATION_AFTER_STOP);
    expect(line, `${label}: space gap between citations in "${line}"`).not.toMatch(
      HAS_SPACE_BETWEEN_CITATIONS,
    );
    expect(line, `${label}: space before stop in "${line}"`).not.toMatch(HAS_SPACE_BEFORE_STOP);
  }
}

async function pairedAgent() {
  const { core } = await startAgentsCore(checkingModel({}, []));
  const sources = await createSourceFolder();
  const docs = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour Report.md", DOC_A),
    await writeSourceFile(sources, "Pier Audit.md", DOC_B),
  ]);
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  for (const doc of docs) await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const cite = async (quote: string): Promise<string> => {
    const { passages } = structured<{ passages: { passageId: string }[] }>(
      await agent.callTool({ name: "search", arguments: { query: quote } }),
    );
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    const handle = citations.find((each) => each.cite !== null)?.cite;
    if (!handle) throw new Error(`Could not cite "${quote}"`);
    return handle;
  };
  return { core, agent, cite, folderId: folder.id };
}

describe("Citations before the stop, strict coverage, and no gaps across every Note path", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=every outside-agent Note write (create_mind, empty Note, append, replace whole including $10 and bold and closing brackets, multi-block rewrite with kept Citations, and list items) puts Citations before the stop, drops strictly covered repeats, keeps distinct same-page quotes, and leaves no space gaps; fails_when=any path leaves a Citation after a stop, drops a distinct quote on the same page, or leaves a space gap.
  it("outside agent: create_mind, empty Note, append, replace (with $, bold, parens, kept Citations), and list items", async () => {
    const { core, agent, cite, folderId } = await pairedAgent();
    const [h1, h2, h3, h4] = await Promise.all([cite(Q_A1), cite(Q_A2), cite(Q_A3), cite(Q_B1)]);

    const markdown = [
      `Loading delays the ferry ${h1} ${h4}. ${h1} ${h3}`,
      `Ticket prices rose to $10 ${h2}.  ${h4}`,
      `(Commuters miss the rail link. ${h4})`,
      `**Bold finding.** ${h1}   ${h2}`,
      `- List item finishes sooner. ${h1} ${h2}`,
      `- Second list item repeats before stop ${h3}   ${h3}.`,
    ].join("\n\n");

    const expectedLines = [
      "Loading delays the ferry [1][4][3].",
      "Ticket prices rose to $10 [2][4].",
      "(Commuters miss the rail link[4].)",
      "Bold finding[1][2].",
      "List item finishes sooner[1][2].",
      "Second list item repeats before stop [3].",
    ];

    const checkNote = async (client: MindClient, label: string, expected = expectedLines) => {
      await client.settled();
      const doc = readMind(client);
      const lines = readLines(doc);
      assertCleanLines(lines, label);
      expect(lines, label).toEqual(expected);
      // Verify the Check's per-sentence Citation sets: distinct quotes on same page ([1], [2], [3]) are all kept.
      const sentences = sentencesOfDoc(doc);
      expect(sentences[0]?.quotes, `${label} sentence 0`).toEqual([Q_A1, Q_B1, Q_A3]);
      expect(sentences[1]?.quotes, `${label} sentence 1`).toEqual([Q_A2, Q_B1]);
      expect(sentences[3]?.quotes, `${label} sentence 3 (same-page distinct quotes)`).toEqual([
        Q_A1,
        Q_A2,
      ]);
      expect(sentences[4]?.quotes, `${label} list item 1`).toEqual([Q_A1, Q_A2]);
      expect(sentences[5]?.quotes, `${label} list item 2 (before-stop repeat dropped)`).toEqual([
        Q_A3,
      ]);
    };

    // 1. create_mind (new Note)
    const created = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Summary", markdown },
      }),
    );
    await checkNote(await connectToMind(core, created.mindId), "agent:create_mind");

    // 2. Write into an empty Note (¶0+)
    const empty = await core.createMind({ title: "Empty", folderId });
    const emptyRead = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: empty.id, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: empty.id,
          version: emptyRead.version,
          changes: [{ paragraph: "¶0+", text: markdown }],
        },
      }),
    );
    await checkNote(await connectToMind(core, empty.id), "agent:empty");

    // 3. Append to an existing Note (¶1+)
    const existing = await core.createMind({ title: "Existing", folderId });
    const existingClient = await connectToMind(core, existing.id);
    await writeMind(existingClient, [note("Seed heading paragraph.")]);
    const existingRead = structured<{ version: string }>(
      await agent.callTool({ name: "read_mind", arguments: { mindId: existing.id, named: true } }),
    );
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: existing.id,
          version: existingRead.version,
          changes: [{ paragraph: "¶1+", text: markdown }],
        },
      }),
    );
    await existingClient.settled();
    const appendedLines = readLines(readMind(existingClient));
    assertCleanLines(appendedLines, "agent:append");
    expect(appendedLines).toEqual(["Seed heading paragraph.", ...expectedLines]);

    // 4. Single-paragraph rewrite with $10, bold, kept Citation placed after stop, and duplicate
    const seeded = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: {
          title: "Rewrite",
          markdown: `Ticket prices rose to $10 ${h2}.`,
        },
      }),
    );
    const seededClient = await connectToMind(core, seeded.mindId);
    const seededRead = structured<{ version: string; markdown: string }>(
      await agent.callTool({
        name: "read_mind",
        arguments: { mindId: seeded.mindId, named: true },
      }),
    );
    const keptHandle = seededRead.markdown.match(/\[cite:[^\]]+\]/)?.[0] ?? "";
    expect(keptHandle).not.toBe("");
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: seeded.mindId,
          version: seededRead.version,
          changes: [
            {
              paragraph: "¶1",
              text: `**Ticket prices** rose to $10. ${keptHandle} ${h4} ${h4}`,
            },
          ],
        },
      }),
    );
    await seededClient.settled();
    const rewrittenLines = readLines(readMind(seededClient));
    assertCleanLines(rewrittenLines, "agent:rewrite-kept-and-dollar");
    expect(rewrittenLines).toEqual(["Ticket prices rose to $10[2][4]."]);

    // 5. Multi-block replacement (newBlocks with kept handle after stop)
    const multiRead = structured<{ version: string; markdown: string }>(
      await agent.callTool({
        name: "read_mind",
        arguments: { mindId: seeded.mindId, named: true },
      }),
    );
    const keptAgain = multiRead.markdown.match(/\[cite:[^\]]+\]/)?.[0] ?? "";
    structured(
      await agent.callTool({
        name: "propose_changes",
        arguments: {
          mindId: seeded.mindId,
          version: multiRead.version,
          changes: [
            {
              paragraph: "¶1",
              text: `First split paragraph. ${keptAgain}\n\n- Bullet split with $10. ${h1} ${h1}`,
            },
          ],
        },
      }),
    );
    await seededClient.settled();
    const splitLines = readLines(readMind(seededClient));
    assertCleanLines(splitLines, "agent:multi-block-kept");
    expect(splitLines).toEqual(["First split paragraph[2].", "Bullet split with $10[1]."]);
  }, 120_000);

  // protects=assistant Note writes (create_mind, edit_mind, answerBlocks, pageBlocks / Add to note, withAnswerChecks) and Edit with AI all put Citations before stops, drop strictly covered repeats while keeping distinct same-page quotes, and preserve carried ClaimCheck marks; fails_when=assistant writes or Edit with AI skip citationsBeforeTheStop or lose carried ClaimCheck marks.
  it("assistant create_mind, Answer blocks, Add to note with carried checks, and Edit with AI", async () => {
    const called = (call: ModelCall, tool: string) =>
      call.results.some((each) => each.tool === tool);
    let mode: "create" | "edit" | "edit-code" | "answer-for-note" | "put-answer" = "create";
    const model = scriptedModel(
      (call) => {
        if (mode === "edit") {
          return {
            text: "Ticket prices rose to $10 [1]. [1] [2]\n\n- List item finishes sooner. [1] [2]",
          };
        }
        if (mode === "edit-code") {
          return { text: "Done. [1]" };
        }
        if (mode === "put-answer") {
          if (!called(call, "add_to_mind")) {
            return { calls: [{ tool: "add_to_mind", input: { answer: true } }] };
          }
          return { text: "Added to the Note." };
        }
        if (mode === "answer-for-note") {
          if (!called(call, "search_documents")) {
            return {
              calls: [{ tool: "search_documents", input: { query: "harbour ferry ramp" } }],
            };
          }
          if (!called(call, "cite")) {
            const shown = call.results
              .filter((each) => each.tool === "search_documents")
              .flatMap((each) => shownPassages(each.text));
            return {
              calls: [
                {
                  tool: "cite",
                  input: {
                    citations: [
                      {
                        marker: 1,
                        passage: shown.find((p) => p.text.includes(Q_A1))?.id ?? "",
                        quote: Q_A1,
                      },
                      {
                        marker: 3,
                        passage: shown.find((p) => p.text.includes(Q_A3))?.id ?? "",
                        quote: Q_A3,
                      },
                    ],
                  },
                },
              ],
            };
          }
          return {
            text: [
              "The 07:40 crossing leaves late most weeks because loading the freight vans takes too long. [^1]",
              "",
              "A second ramp at Kestrel Bay is scheduled for 2029. [^3]",
            ].join("\n"),
          };
        }
        if (!called(call, "search_documents")) {
          return {
            calls: [
              { tool: "search_documents", input: { query: "harbour ferry crossing" } },
              { tool: "search_documents", input: { query: "rail connection commuters" } },
            ],
          };
        }
        if (!called(call, "cite")) {
          const shown = call.results
            .filter((each) => each.tool === "search_documents")
            .flatMap((each) => shownPassages(each.text));
          const citations = ALL_QUOTES.map((quote, index) => ({
            marker: index + 1,
            passage: shown.find((p) => p.text.includes(quote))?.id ?? "",
            quote,
          }));
          return { calls: [{ tool: "cite", input: { citations } }] };
        }
        if (!called(call, "create_mind")) {
          return {
            calls: [
              {
                tool: "create_mind",
                input: {
                  title: "Assistant summary",
                  content: [
                    "Loading delays the ferry [^1] [^4]. [^1] [^3]",
                    "Ticket prices rose to $10 [^2].  [^4]",
                    "- List item finishes sooner. [^1] [^2]",
                  ].join("\n\n"),
                },
              },
            ],
          };
        }
        return { text: "Written into the Note." };
      },
      { generate: judgesNothing },
    );

    const { core } = await setUpWithDocuments(model, [
      { name: "Harbour Report.md", contents: DOC_A },
      { name: "Pier Audit.md", contents: DOC_B },
    ]);

    const answer = await askAssistant(core, { text: "Based on my files, write a summary" });
    const created = changesIn(answer).find((change) => change.created);
    expect(created).toBeDefined();
    const client = await connectToMind(core, created?.mindId ?? "");
    await client.settled();
    const createdLines = readLines(readMind(client));
    assertCleanLines(createdLines, "assistant:create_mind");
    expect(createdLines).toEqual([
      "Loading delays the ferry [1][4][3].",
      "Ticket prices rose to $10 [2][4].",
      "List item finishes sooner[1][2].",
    ]);

    // Edit with AI on a paragraph with existing Citations + $10 + duplicate
    mode = "edit";
    const seededMind = await core.createMind({ title: "Edit target" });
    const seededClient = await connectToMind(core, seededMind.id);
    const foundCitations = readMind(client)
      .child(1)
      .content.content.filter((n) => n.type.name === CITATION_NODE)
      .slice(0, 2)
      .map((n) => ({ type: CITATION_NODE, attrs: n.attrs }));
    await writeMind(seededClient, [
      {
        type: "paragraph",
        attrs: { id: "edit-block-1" },
        content: [
          { type: "text", text: "Ticket prices rose " },
          foundCitations[0] as { type: string; attrs: Record<string, unknown> },
          { type: "text", text: " and " },
          foundCitations[1] as { type: string; attrs: Record<string, unknown> },
          { type: "text", text: "." },
        ],
      },
    ]);
    await seededClient.settled();
    const editResult = await core.editWithAi(
      wholeParagraph(seededClient, seededMind.id, "edit-block-1", "improve"),
    );
    expect(editResult).toMatchObject({ kind: "proposed" });
    await resolveChanges(seededClient, "accept");
    await seededClient.settled();
    const editedLines = readLines(readMind(seededClient));
    assertCleanLines(editedLines, "editWithAi");
    expect(editedLines).toEqual([
      "Ticket prices rose to $10 [1][4].",
      "- List item finishes sooner[1][4].",
    ]);

    // Echoing code-marked `Done.` followed by a Citation neither splits the inline code nor proposes a diff.
    mode = "edit-code";
    const codeMind = await core.createMind({ title: "Code target" });
    const codeClient = await connectToMind(core, codeMind.id);
    await writeMind(codeClient, [
      {
        type: "paragraph",
        attrs: { id: "code-block-1" },
        content: [
          { type: "text", text: "Done.", marks: [{ type: "code" }] },
          { type: "text", text: " " },
          foundCitations[0] as { type: string; attrs: Record<string, unknown> },
        ],
      },
    ]);
    await codeClient.settled();
    const codeEditResult = await core.editWithAi(
      wholeParagraph(codeClient, codeMind.id, "code-block-1", "improve"),
    );
    expect(codeEditResult).toMatchObject({ kind: "unchanged" });
    await codeClient.settled();
    expect(readLines(readMind(codeClient))).toEqual(["Done. [1]"]);

    // Put answer in Note (add_to_mind with answer: true -> lastAnswerOf -> withAnswerChecks(pageBlocks(...))):
    // Citations written after full stops with an English space before them land before each stop.
    const reviewMind = await core.createMind({ title: "Ferry review" });
    const reviewClient = await connectToMind(core, reviewMind.id);
    await writeMind(reviewClient, [note("Draft notes for the quarterly review.")]);
    await reviewClient.settled();
    mode = "answer-for-note";
    const ferryAnswer = await askAssistant(core, {
      text: "Why is the early crossing late and when does the second ramp open?",
      mindId: reviewMind.id,
    });
    mode = "put-answer";
    await askAssistant(core, {
      text: "Put that answer in the Note",
      mindId: reviewMind.id,
      conversationId: ferryAnswer.conversationId,
    });
    await reviewClient.settled();
    const putAnswerLines = readLines(readMind(reviewClient));
    assertCleanLines(putAnswerLines, "assistant:put_answer_in_note");
    expect(putAnswerLines).toEqual([
      "Draft notes for the quarterly review.",
      "The 07:40 crossing leaves late most weeks because loading the freight vans takes too long[1].",
      "A second ramp at Kestrel Bay is scheduled for 2029[3].",
    ]);

    // answerBlocks + pageBlocks ("Add to note") + withAnswerChecks carrying ClaimCheck marks
    const markedCitations: MarkedCitation[] = [
      {
        marker: 1,
        passageId: "p-1",
        documentId: "doc-a",
        documentName: "Harbour Report",
        contentHash: "hash-a",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: Q_A1,
        check: "found",
        checkReason: null,
        judgedAt: "2026-12-04T10:00:00.000Z",
        verdict: "Supported.",
      },
      {
        marker: 2,
        passageId: "p-2",
        documentId: "doc-a",
        documentName: "Harbour Report",
        contentHash: "hash-a",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: Q_A2,
        check: "found",
        checkReason: null,
        judgedAt: "2026-12-04T10:00:00.000Z",
        verdict: "Supported.",
      },
    ];
    const ans = {
      id: "ans-1",
      status: "done" as const,
      text: "Loading delays the ferry [^1] [^2]. [^1]\n\n- List item finishes sooner. [^1] [^2]",
      citations: markedCitations,
      figures: [],
    };
    const rendered = answerBlocks(ans);
    const addedToNote = withAnswerChecks(pageBlocks(ans), ans, null);
    for (const [label, blocks] of [
      ["answerBlocks", rendered],
      ["pageBlocks+checks", addedToNote],
    ] as const) {
      const textOf = (nodes: typeof blocks): string[] =>
        nodes.flatMap((block) =>
          block.type === "paragraph"
            ? [
                (block.content ?? [])
                  .map((n) =>
                    n.type === CITATION_NODE
                      ? `[${ALL_QUOTES.indexOf(String(n.attrs?.quote) as (typeof ALL_QUOTES)[number]) + 1}]`
                      : (n.text ?? ""),
                  )
                  .join(""),
              ]
            : block.content
              ? textOf(block.content)
              : [],
        );
      const lines = textOf(blocks);
      assertCleanLines(lines, label);
      expect(lines, label).toEqual([
        "Loading delays the ferry [1][2].",
        "List item finishes sooner[1][2].",
      ]);
    }
    // Carried ClaimCheck marks survive deduplication of [^1] on Add to note.
    const carriedMarks = JSON.stringify(addedToNote).includes(CLAIM_CHECK_MARK);
    expect(carriedMarks).toBe(true);

    // Warning states and unsure words are never dropped by a covering found Citation, and
    // carriedChecks follows dedupeCoveredCitations so ClaimCheck marks still match.
    const warnBase: MarkedCitation = {
      marker: 1,
      passageId: "p-1",
      documentId: "doc-a",
      documentName: "Harbour Report",
      contentHash: "hash-a",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "x y z",
      check: "found",
      checkReason: null,
      judgedAt: "2026-12-04T10:00:00.000Z",
    };
    const contradictedAns = {
      id: "ans-contradicted",
      status: "done" as const,
      text: "Loading delays the crossing [^1] [^2].",
      citations: [
        { ...warnBase, marker: 1, quote: "x", check: "found" as const },
        {
          ...warnBase,
          marker: 2,
          passageId: "p-2",
          quote: "x",
          check: "contradicted" as const,
          verdict: "The report says otherwise.",
        },
      ],
      figures: [],
    };
    const contradictedBlocks = withAnswerChecks(pageBlocks(contradictedAns), contradictedAns, null);
    const contradictedChecks = (contradictedBlocks[0]?.content ?? [])
      .filter((n) => n.type === CITATION_NODE)
      .map((n) => n.attrs?.check);
    expect(contradictedChecks).toEqual(["found", "contradicted"]);
    expect(JSON.stringify(contradictedBlocks)).toContain('"state":"contradicted"');

    const notFoundAns = {
      id: "ans-not-found",
      status: "done" as const,
      text: "Loading delays the crossing [^1] [^2].",
      citations: [
        { ...warnBase, marker: 1, quote: "x y z", check: "found" as const },
        {
          ...warnBase,
          marker: 2,
          passageId: "p-2",
          quote: "y",
          check: "not-found" as const,
        },
      ],
      figures: [],
    };
    const notFoundChecks = (answerBlocks(notFoundAns)[0]?.content ?? [])
      .filter((n) => n.type === CITATION_NODE)
      .map((n) => n.attrs?.check);
    expect(notFoundChecks).toEqual(["found", "not-found"]);

    const unsureAns = {
      id: "ans-unsure",
      status: "done" as const,
      text: "Loading delays the crossing [^1] [^2].",
      citations: [
        { ...warnBase, marker: 1, quote: "x", check: "found" as const },
        {
          ...warnBase,
          marker: 2,
          passageId: "p-2",
          quote: "x",
          check: "found" as const,
          unsure: ["ten"],
        },
      ],
      figures: [],
    };
    const unsureBlocks = withAnswerChecks(pageBlocks(unsureAns), unsureAns, null);
    const unsureCites = (unsureBlocks[0]?.content ?? []).filter((n) => n.type === CITATION_NODE);
    expect(unsureCites.some((n) => Array.isArray(n.attrs?.unsure))).toBe(true);
    expect(JSON.stringify(unsureBlocks)).toContain(CLAIM_CHECK_MARK);
  }, 60_000);

  // protects=when an assistant create_mind sentence has a covering found Citation and a narrower not-found Citation on the same Document and covered page span, both stay in the Note and the Answer's notFound count is unchanged; fails_when=the covering found Citation drops the not-found Citation or decrements notFound.
  it("assistant create_mind keeps a covered not-found Citation and its notFound count", async () => {
    const page1Lines = [
      ...Array.from(
        { length: 42 },
        (_, i) =>
          `Harbour operations log entry ${i + 1} covering routine morning berth checks and tidal notes.`,
      ),
      "Loading freight vans",
    ];
    const page2Lines = [
      "delays the 07:40 crossing by fourteen minutes.",
      ...Array.from(
        { length: 42 },
        (_, i) =>
          `Harbour maintenance log entry ${i + 1} covering south dock gates and inspection records.`,
      ),
    ];
    const pdf = buildPdf([{ lines: page1Lines }, { lines: page2Lines }]);

    const called = (call: ModelCall, tool: string) =>
      call.results.some((each) => each.tool === tool);
    let createMindResultText = "";
    const model = scriptedModel(
      (call) => {
        const createResult = call.results.find((each) => each.tool === "create_mind");
        if (createResult) {
          createMindResultText = createResult.text;
          return { text: "Created the Note." };
        }
        if (!called(call, "search_documents")) {
          return {
            calls: [
              {
                tool: "search_documents",
                input: { query: "routine morning berth checks entry 1" },
              },
              {
                tool: "search_documents",
                input: { query: "freight vans delays crossing fourteen" },
              },
            ],
          };
        }
        if (!called(call, "cite")) {
          const shown = call.results
            .filter((each) => each.tool === "search_documents")
            .flatMap((each) => shownPassages(each.text));
          const spansBoth = shown.find(
            (p) =>
              p.text.includes("Loading freight vans") &&
              p.text.includes("delays the 07:40 crossing"),
          );
          const pageOneOnly = shown.find(
            (p) =>
              p.text.includes("routine morning berth checks") &&
              !p.text.includes("delays the 07:40 crossing"),
          );
          return {
            calls: [
              {
                tool: "cite",
                input: {
                  citations: [
                    {
                      marker: 1,
                      passage: spansBoth?.id ?? "",
                      pageFrom: 1,
                      pageTo: 2,
                      quote: Q_A1,
                    },
                    {
                      marker: 2,
                      passage: pageOneOnly?.id ?? "",
                      pageFrom: 1,
                      pageTo: 1,
                      quote: "delays the 07:40 crossing",
                    },
                  ],
                },
              },
            ],
          };
        }
        return {
          calls: [
            {
              tool: "create_mind",
              input: {
                title: "Delay check",
                content: "Loading delays the crossing [^1] [^2].",
              },
            },
          ],
        };
      },
      { generate: judgesNothing },
    );

    const { core } = await setUpWithDocuments(model, [{ name: "Harbour.pdf", contents: pdf }]);
    const answer = await askAssistant(core, { text: "Write a Note about the crossing delay" });
    const created = changesIn(answer).find((change) => change.created);
    expect(created).toBeDefined();
    expect(createMindResultText).toContain("1 of their Citations wasn't found in its source");

    const client = await connectToMind(core, created?.mindId ?? "");
    await client.settled();
    const checks: string[] = [];
    readMind(client).descendants((node) => {
      if (node.type.name === CITATION_NODE) checks.push(String(node.attrs.check));
    });
    expect(checks).toEqual(["found", "not-found"]);
  }, 60_000);

  // protects=conversation replies (replyBlocks) and Put it in the Note (replyBlocksToInsert) place Citations before stops, drop strictly covered repeats while keeping same-page distinct quotes, and preserve Check per-sentence Citation coverage; fails_when=replies or Put it in the Note leave Citations after stops or duplicate a Passage.
  it("conversation replies (replyBlocks) and Put it in the Note (replyBlocksToInsert)", () => {
    const mk = (token: string, quote: string, page = 1): NoteCitation => {
      const citation: Citation = {
        passageId: `p-${token}`,
        documentId: "doc-a",
        documentName: "Harbour Report",
        contentHash: "hash-a",
        pageFrom: page,
        pageTo: page,
        location: null,
        quote,
        check: "found",
        checkReason: null,
      };
      return { token, documentName: "Harbour Report", quote, citation };
    };
    const citations = [mk("a1", Q_A1, 1), mk("a2", Q_A2, 1), mk("b1", Q_B1, 2)];
    const reply = [
      "Loading delays the ferry [cite:a1] [cite:b1]. [cite:a1] [cite:a2]",
      "- List item finishes sooner. [cite:a1] [cite:a2]",
    ].join("\n\n");

    for (const [label, blocks] of [
      ["replyBlocks", replyBlocks(reply, citations)],
      ["replyBlocksToInsert", replyBlocksToInsert(reply, citations, null).blocks],
    ] as const) {
      const lines: string[] = [];
      const walk = (nodes: typeof blocks) => {
        for (const node of nodes) {
          if (node.type === "paragraph") {
            lines.push(
              (node.content ?? [])
                .map((n) =>
                  n.type === CITATION_NODE
                    ? `[${ALL_QUOTES.indexOf(String(n.attrs?.quote) as (typeof ALL_QUOTES)[number]) + 1}]`
                    : (n.text ?? ""),
                )
                .join(""),
            );
          } else if (node.content) {
            walk(node.content);
          }
        }
      };
      walk(blocks);
      assertCleanLines(lines, label);
      expect(lines, label).toEqual([
        "Loading delays the ferry[1][4][2].",
        "List item finishes sooner[1][2].",
      ]);
      // Confirm same-page distinct quotes Q_A1 and Q_A2 are both preserved and neither covers the other.
      expect(
        citedAttributesCover(
          citations[0]?.citation as unknown as Record<string, unknown>,
          citations[1]?.citation as unknown as Record<string, unknown>,
        ),
      ).toBe(false);
    }

    // Persisted pre-fix checked reply (with `. [1]` after full stops + stored ClaimCheck mark):
    // Put it in the Note moves Citations before each stop and keeps the stored ClaimCheck mark.
    const a3 = mk("a3", Q_A3, 1);
    const schema = getSchema(noteExtensions());
    const preFixParagraph = (sentence: string, cited: NoteCitation, id: string) => ({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: sentence,
          marks: [
            {
              type: CLAIM_CHECK_MARK,
              attrs: {
                id,
                state: "supported",
                reason: null,
                says: "Supported.",
                text: sentence,
                evidence: cited.citation,
                checkedAt: "2026-12-04T10:00:00.000Z",
                scope: { folderId: null, chosen: null, widened: true },
                versions: [{ documentId: "doc-a", contentHash: "hash-a" }],
                outside: true,
              },
            },
          ],
        },
        { type: "text", text: " " },
        { type: CITATION_NODE, attrs: cited.citation },
      ],
    });
    const checkDoc = new Y.Doc();
    prosemirrorToYXmlFragment(
      schema.nodeFromJSON({
        type: "doc",
        content: [
          preFixParagraph(
            "The 07:40 crossing leaves late most weeks because loading the freight vans takes too long.",
            citations[0] as NoteCitation,
            "chk-1",
          ),
          preFixParagraph("A second ramp at Kestrel Bay is scheduled for 2029.", a3, "chk-2"),
        ],
      }),
      checkDoc.getXmlFragment(MIND_CONTENT_FIELD),
    );
    const inserted = replyBlocksToInsert(
      "",
      [citations[0] as NoteCitation, a3],
      Y.encodeStateAsUpdate(checkDoc),
    );
    checkDoc.destroy();
    const insertedLines = inserted.blocks.map((block) =>
      (block.content ?? [])
        .map((n) =>
          n.type === CITATION_NODE
            ? `[${ALL_QUOTES.indexOf(String(n.attrs?.quote) as (typeof ALL_QUOTES)[number]) + 1}]`
            : (n.text ?? ""),
        )
        .join(""),
    );
    assertCleanLines(insertedLines, "replyBlocksToInsert:checked");
    expect(insertedLines).toEqual([
      "The 07:40 crossing leaves late most weeks because loading the freight vans takes too long[1].",
      "A second ramp at Kestrel Bay is scheduled for 2029[3].",
    ]);
    expect(JSON.stringify(inserted.blocks)).toContain(CLAIM_CHECK_MARK);
  });
});
