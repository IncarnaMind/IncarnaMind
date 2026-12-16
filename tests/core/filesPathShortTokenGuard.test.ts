/**
 * Guards ordinary text against short-token stripping on the conversation-files path (#4392):
 * - Slices/indices attached to a letter, digit, underscore, `]`, or `)` (including in headings,
 *   blockquotes, table cells, CJK prose, and 4-space indented code blocks), plus fenced code,
 *   inline code, POSIX classes, smileys, numeric slices, and escaped brackets land byte-for-byte
 *   as on `main` across `propose_changes`, `create_mind`, and `propose_deck_changes`.
 * - Standalone leftover handles (`[:missing-handle-999]`, `[:tada]`, adjacent `[:h1][:h2]`) are
 *   stripped and reported with files-path advice (EN and zh-CN) ONLY when `conversationFiles` is
 *   on, never when the switch is off.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildAcceptProposalsUpdate } from "../../eval/ownAiLive/noteInspect";
import { ALL_SHARED_ID, CITATION_NODE } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { translate } from "../../src/shared/i18n";
import { withoutInertBrackets } from "../../src/shared/inertBrackets";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { para, pptxOf, sp, txBody, xfrm } from "../helpers/pptx";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

/** 13 ordinary-text shapes that must stay byte-identical to main on the files path. */
const ORDINARY_SHAPES: readonly [string, string][] = [
  ["attached-rows-limit", "Take rows[:limit] from the list."],
  ["attached-s-end", "Use s[:end] for the prefix."],
  ["attached-s-n-minus-1", "Trim s[:n-1] before joining."],
  ["attached-s-max-len", "Cap s[:max_len] to fit."],
  ["attached-x-k2", "Slice x[:k2] directly."],
  ["attached-digit-and-underscore", "Keep x2[:limit] and my_var[:end]."],
  ["attached-bracket-and-paren", "Read a[0][:limit] and fn()[:end]."],
  ["blockquote", "> Take rows[:limit] from the list."],
  ["heading", "## Using rows[:limit] safely"],
  ["table-cell", "| Expr | Meaning |\n| --- | --- |\n| rows[:limit] | s[:end] |"],
  ["cjk-prose", "从列表里取出 rows[:limit]，或取数组[:end]。"],
  ["indented-code-block", "Example:\n\n    x = s[:end]\n    y = [:tada]"],
  ["tab-indented-code-slice", "Example:\n\n\tx = s[:end]\n\ty = [:tada]"],
];

/** 21 already-safe shapes that must keep landing byte-identical to main on both paths. */
const SAFE_SHAPES: readonly [string, string][] = [
  ["fenced-backtick", "```python\nx = s[:end]\ny = [:missing-handle-999]\n```"],
  ["fenced-tilde", "~~~python\ny = [:tada]\n~~~"],
  ["inline-code-slice", "Keep `rows[:limit]` literal."],
  ["inline-code-handle", "Keep `[:missing-handle-999]` literal."],
  ["inline-code-double-tick", "Keep ``[:tada]`` literal."],
  ["posix-alpha", "Match [:alpha:] characters."],
  ["posix-digit", "Match [:digit:] characters."],
  ["posix-space", "Match [:space:] characters."],
  ["posix-alnum", "Match [:alnum:] characters."],
  ["posix-punct", "Match [:punct:] characters."],
  ["posix-upper", "Match [:upper:] characters."],
  ["smiley-happy", "Looks good [:)] today."],
  ["smiley-sad", "Looks off [:(] today."],
  ["smiley-grin", "Great news [:D] today."],
  ["smiley-tongue", "Just kidding [:P] today."],
  ["smiley-slant", "Not sure [:/] today."],
  ["numeric-slice-30", "Take [:30] items."],
  ["numeric-slice-0", "Take [:0] items."],
  ["step-slice", "Step [::2] items."],
  ["empty-slice", "Empty [:] slice."],
  ["escaped-short-token", "Escaped \\[:missing-handle-999] stays literal."],
];

/**
 * Indented lines, loose nested lists, ordered continuations, and indented blockquotes carrying
 * real handles or `[cite:…]` tags: indentation must never skip what `main` handles (#4392).
 */
const INDENTED_CITATION_SHAPES: readonly [string, string, readonly string[]][] = [
  [
    "indented-4space-handle",
    "Text:\n\n    The ferry carried 212,000 passengers [:1.1ab].",
    ["[:1.1ab]"],
  ],
  ["indented-4space-cite", "Text:\n\n    Fact [cite:missing999].", ["[cite:missing999]"]],
  [
    "indented-tab-handle",
    "Text:\n\n\tThe ferry carried 212,000 passengers [:1.1ab].",
    ["[:1.1ab]"],
  ],
  ["indented-tab-cite", "Text:\n\n\tFact [cite:missing999].", ["[cite:missing999]"]],
  [
    "ordered-continuation-cite",
    "1. Decision\n\n    Para one.\n\n    Continuation [cite:missing999].",
    ["[cite:missing999]"],
  ],
  [
    "blockquote-indented-handle",
    "> Quote:\n>\n>     The ferry carried 212,000 passengers [:1.1ab].",
    ["[:1.1ab]"],
  ],
  ["blockquote-indented-cite", "> Quote:\n>\n>     Fact [cite:missing999].", ["[cite:missing999]"]],
  [
    "loose-nested-unordered-en",
    "- Decision A [:1.1ab]\n    - detail [:1.2ab]\n\n    - detail2 [:1.3ab]",
    ["[:1.1ab]", "[:1.2ab]", "[:1.3ab]"],
  ],
  [
    "loose-nested-ordered-en",
    "1. Decision A [:1.1ab]\n    1. detail [:1.2ab]\n\n    2. detail2 [:1.3ab]",
    ["[:1.1ab]", "[:1.2ab]", "[:1.3ab]"],
  ],
  [
    "loose-nested-zh",
    "- 决定甲 [:1.1ab]\n    - 细节一 [:1.2ab]\n\n    - 细节二 [:1.3ab]",
    ["[:1.1ab]", "[:1.2ab]", "[:1.3ab]"],
  ],
  [
    "list-second-para-en",
    "1. Decision\n\n    Para [:1.1ab].\n\n    Para [:1.2cd].",
    ["[:1.1ab]", "[:1.2cd]"],
  ],
  [
    "list-second-para-zh",
    "1. 决定\n\n    第一段 [:1.1ab]。\n\n    第二段 [:1.2cd]。",
    ["[:1.1ab]", "[:1.2cd]"],
  ],
];

const ALL_GUARDED_SHAPES = [...ORDINARY_SHAPES, ...SAFE_SHAPES];

function countCitationNodes(doc: ReturnType<typeof readMind>): number {
  let count = 0;
  doc.descendants((node) => {
    if (node.type.name === CITATION_NODE) count++;
  });
  return count;
}

async function runWithFilesMode<T>(
  files: boolean,
  language: "en" | "zh-CN",
  act: (
    agent: Agent,
    ctx: {
      core: Awaited<ReturnType<typeof startAgentsCore>>["core"];
      folderId: string;
      mindId: string;
      deckDocId: string;
    },
  ) => Promise<T>,
  options?: { withDeck?: boolean },
): Promise<T> {
  let resultValue: T | undefined;
  let runError: unknown = null;
  let folderId = "";
  let mindId = "";
  let deckDocId = "";
  let coreRef: Awaited<ReturnType<typeof startAgentsCore>>["core"] | null = null;

  const runner: OwnAiRunner = {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => false,
    status: async () => ({ kind: "ready" }),
    async run(request) {
      request.started?.();
      if (files) {
        expect(request.instructions).not.toContain("could not lay out");
      }
      const agent = await connectLegacyAgent(request.server);
      try {
        if (!coreRef) throw new Error("Missing core");
        resultValue = await act(agent, { core: coreRef, folderId, mindId, deckDocId });
        return { kind: "finished", reply: "Done." };
      } catch (error) {
        runError = error;
        throw error;
      } finally {
        await agent.close();
      }
    },
  };

  let wiredOwnAi: OwnAiRunner = runner;
  let store: ReturnType<typeof createConversationFilesStore> | undefined;
  if (files) {
    const conversationsDir = await createTempDataFolder();
    const folderFor = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => conversationsDir,
    });
    wiredOwnAi = { ...runner, folder: folderFor };
  }

  const { core } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: wiredOwnAi,
      ...(files && store ? { conversationFiles: true, conversationFilesStore: store } : {}),
    },
    { modelSetUp: false },
  );
  coreRef = core;
  try {
    await core.updateSettings({ user: { language } });
    const sources = await createSourceFolder();
    const folder = await core.createLibraryGroup({ name: "Briefs", description: "" });
    folderId = folder.id;
    const ferryPath = await writeSourceFile(
      sources,
      "Ferry.md",
      "# Ferry\n\nIn 2025, the municipal ferry carried 212,000 passengers.\n",
    );
    const paths = [ferryPath];
    if (options?.withDeck) {
      const deckPath = join(sources, "Slices.pptx");
      const slideXml = sp({
        id: 2,
        name: "Box",
        spPr: xfrm(457_200, 914_400, 5_000_000, 914_400),
        body: txBody(para("Initial text.")),
      });
      await writeFile(deckPath, new Uint8Array(pptxOf({ slides: [{ shapes: slideXml }] })));
      paths.push(deckPath);
    }
    const added = await addAndProcess(core, paths);
    for (const doc of added) {
      await core.assignDocumentGroup(doc.id, folderId);
    }
    if (options?.withDeck) {
      deckDocId = added[1]?.id ?? "";
      expect(deckDocId).toBeTruthy();
    }

    await core.setAgentsEnabled(true);
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    const claude = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const mind = await core.createMind({ title: "Guard Note", folderId });
    mindId = mind.id;
    const done = new Promise<string>((resolve) => {
      const off = core.on("agents.noteTurn", (ev) => {
        if (ev.mindId === mind.id && ev.state !== "working") {
          off();
          resolve(ev.state);
        }
      });
    });
    const started = await core.askInNote({
      mindId: mind.id,
      words: "Run guard checks.",
      pairingId: claude.pairing.id,
    });
    expect(started.kind).toBe("started");
    const finalState = await done;
    if (runError !== null) throw runError;
    expect(finalState).toBe("landed");
    if (resultValue === undefined) throw new Error("Runner did not produce a result");
    return resultValue;
  } finally {
    core.close();
  }
}

beforeAll(() => buildAgentShim(), 60_000);

describe("Conversation-files short-token guard (#4392)", () => {
  // protects=ordinary slices/indices (after letter/digit/underscore/]/), in prose/blockquote/heading/table/CJK/indented code) and all 21 already-safe shapes land byte-for-byte identically to main through propose_changes and create_mind on the files path (#4392); fails_when=FILES_SHORT_TOKEN eats rows[:limit], s[:end], indented code, or any of the 33 guarded shapes
  it("lands all 13 ordinary-text shapes and 21 already-safe shapes byte-for-byte as on main in propose_changes and create_mind", async () => {
    const collect = (files: boolean) =>
      runWithFilesMode(files, "en", async (agent, { core, folderId, mindId }) => {
        // Group into 6 create_mind Notes (staying under MAX_NOTES_AN_HOUR = 20) while testing
        // every one of the 33 shapes through both create_mind and individual propose_changes calls.
        const createdMarkdown: Record<string, string> = {};
        const createdText: Record<string, string> = {};
        const groupSize = 6;
        for (let offset = 0; offset < ALL_GUARDED_SHAPES.length; offset += groupSize) {
          const slice = ALL_GUARDED_SHAPES.slice(offset, offset + groupSize);
          const groupKey = `group-${offset}`;
          const combined = slice.map(([, body]) => body).join("\n\n");
          const made = structured<{ mindId: string; citations: unknown[] }>(
            await agent.callTool({
              name: "create_mind",
              arguments: { title: `Create ${groupKey}`, folderId, markdown: combined },
            }),
          );
          expect(made.citations, `create_mind(${groupKey}) files=${files}`).toEqual([]);
          const read = structured<{ markdown: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
          );
          createdMarkdown[groupKey] = read.markdown;
          createdText[groupKey] = withoutInertBrackets(
            readMind(await connectToMind(core, made.mindId)).textContent,
          );
        }

        const proposedText: Record<string, string> = {};
        for (const [label, body] of ALL_GUARDED_SHAPES) {
          const snapBefore = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          const prop = structured<{ status: string; citations: unknown[] }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: snapBefore.version,
                changes: [{ paragraph: "¶end+", text: body }],
              },
            }),
          );
          expect(prop.status, `propose_changes(${label}) files=${files}`).toBe("applied");
          expect(prop.citations, `propose_changes(${label}) files=${files}`).toEqual([]);
          const snap = (await core.readMindContents([mindId]))[0];
          if (snap) {
            const update = buildAcceptProposalsUpdate(snap);
            if (update) await core.applyMindUpdate(mindId, update);
          }
          const client = await connectToMind(core, mindId);
          proposedText[label] = withoutInertBrackets(readMind(client).textContent);
        }
        return { createdMarkdown, createdText, proposedText };
      });

    const onMain = await collect(false);
    const onFiles = await collect(true);

    expect(ALL_GUARDED_SHAPES).toHaveLength(34);
    for (const groupKey of Object.keys(onMain.createdMarkdown)) {
      expect(onFiles.createdMarkdown[groupKey], `create_mind mismatch for ${groupKey}`).toBe(
        onMain.createdMarkdown[groupKey],
      );
      expect(onFiles.createdText[groupKey], `create_mind text mismatch for ${groupKey}`).toBe(
        onMain.createdText[groupKey],
      );
    }
    for (const [label] of ALL_GUARDED_SHAPES) {
      expect(onFiles.proposedText[label], `propose_changes mismatch for ${label}`).toBe(
        onMain.proposedText[label],
      );
    }
    expect(onFiles.createdText["group-0"]).toContain("Take rows[:limit] from the list.");
    expect(onFiles.createdText["group-6"]).toContain("x = s[:end]");
    expect(onFiles.createdText["group-6"]).toContain("y = [:tada]");
  }, 60_000);

  // protects=standalone leftover handles are stripped and reported with exact EN and zh-CN files-path advice ONLY when conversationFiles is on, and stay untouched when the switch is off (#4392); fails_when=switch-off strips [:missing-handle-999] or [:tada], or zh-CN advice diverges from English
  it.each([
    ["en", false],
    ["en", true],
    ["zh-CN", true],
  ] as const)(
    "strips standalone leftover handles only when conversationFiles is on and matches EN/zh-CN advice (%s, files=%s)",
    async (language, files) => {
      const result = await runWithFilesMode(
        files,
        language,
        async (agent, { core, folderId, mindId }) => {
          const snap1 = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          const propSingle = structured<{
            status: string;
            citations: { check: string; cite?: string; text?: string }[];
            done?: string;
          }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: snap1.version,
                changes: [
                  {
                    paragraph: "¶end+",
                    text: "The ferry carried 212,000 passengers [:missing-handle-999].",
                  },
                ],
              },
            }),
          );
          const rawSnap = (await core.readMindContents([mindId]))[0];
          if (rawSnap) {
            const update = buildAcceptProposalsUpdate(rawSnap);
            if (update) await core.applyMindUpdate(mindId, update);
          }
          const afterProp = withoutInertBrackets(
            readMind(await connectToMind(core, mindId)).textContent,
          );

          const madeTada = structured<{
            mindId: string;
            citations: { check: string; cite?: string; text?: string }[];
          }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title: "Tada Note",
                folderId,
                markdown: "Party time [:tada] and adjacent [:h1][:h2].",
              },
            }),
          );
          const tadaText = withoutInertBrackets(
            readMind(await connectToMind(core, madeTada.mindId)).textContent,
          );

          return { propSingle, afterProp, madeTada, tadaText };
        },
      );

      const expectedAdvice = translate(language, "agents.propose.citationUnknownFilesPath");
      if (language === "zh-CN") {
        expect(expectedAdvice).toBe("未添加：请用纯 Markdown 直接引用文档原文；引用来自核对。");
        expect(expectedAdvice).not.toContain("不需要写引用标识");
      }

      if (files) {
        expect(result.propSingle.done).toBeUndefined();
        expect(result.propSingle.citations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              check: "unknown",
              cite: "[:missing-handle-999]",
              text: expect.stringContaining(expectedAdvice),
            }),
          ]),
        );
        expect(result.afterProp).not.toContain("[:missing-handle-999]");
        expect(result.afterProp).toContain("The ferry carried 212,000 passengers");

        expect(result.madeTada.citations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              check: "unknown",
              cite: "[:tada]",
              text: expect.stringContaining(expectedAdvice),
            }),
            expect.objectContaining({ check: "unknown", cite: "[:h1]" }),
            expect.objectContaining({ check: "unknown", cite: "[:h2]" }),
          ]),
        );
        expect(result.tadaText).not.toContain("[:tada]");
        expect(result.tadaText).not.toContain("[:h1]");
        expect(result.tadaText).not.toContain("[:h2]");
      } else {
        // Switch off: must NEVER strip ordinary or non-handle [:...] tokens.
        expect(result.propSingle.citations).toEqual([]);
        expect(result.afterProp).toContain("[:missing-handle-999]");
        expect(result.madeTada.citations).toEqual([]);
        expect(result.tadaText).toContain("[:tada]");
        expect(result.tadaText).toContain("[:h1][:h2]");
      }
    },
    60_000,
  );

  // protects=propose_deck_changes keeps ordinary slice text (rows[:limit]) byte-identical on the files path while stripping standalone leftover handles only when conversationFiles is on (#4392); fails_when=deck edits eat rows[:limit] or strip [:missing-handle-999] with switch off
  it.each([false, true])(
    "preserves rows[:limit] and handles standalone tokens in propose_deck_changes (files=%s)",
    async (files) => {
      const outcome = await runWithFilesMode(
        files,
        "en",
        async (agent, { core, deckDocId }) => {
          const read1 = structured<{ version: string }>(
            await agent.callTool({ name: "read_deck", arguments: { documentId: deckDocId } }),
          );

          const ordinaryProp = structured<{
            status: string;
            unfoundCitations?: string[];
          }>(
            await agent.callTool({
              name: "propose_deck_changes",
              arguments: {
                documentId: deckDocId,
                version: read1.version,
                summary: "Ordinary slice paragraph",
                changes: [
                  {
                    kind: "text",
                    slide: 1,
                    shape: "2",
                    paragraphs: ["Take rows[:limit] from the list."],
                  },
                ],
              },
            }),
          );
          const pendingOrdinary = await core.deckProposals(deckDocId);
          const ordinaryProposalId = pendingOrdinary[0]?.id;
          expect(ordinaryProposalId).toBeTruthy();
          if (ordinaryProposalId) await core.acceptDeckProposal(ordinaryProposalId);

          const read2 = structured<{ version: string }>(
            await agent.callTool({ name: "read_deck", arguments: { documentId: deckDocId } }),
          );
          const ordinaryLanded = JSON.stringify(read2);

          const badProp = structured<{
            status: string;
            unfoundCitations?: string[];
          }>(
            await agent.callTool({
              name: "propose_deck_changes",
              arguments: {
                documentId: deckDocId,
                version: read2.version,
                summary: "Standalone handle paragraph",
                changes: [
                  {
                    kind: "text",
                    slide: 1,
                    shape: "2",
                    paragraphs: ["The ferry carried 212,000 passengers [:missing-handle-999]."],
                  },
                ],
              },
            }),
          );
          const pendingBad = await core.deckProposals(deckDocId);
          const badProposalId = pendingBad.find((p) => p.id !== ordinaryProposalId)?.id;
          expect(badProposalId).toBeTruthy();
          if (badProposalId) await core.acceptDeckProposal(badProposalId);
          const read3 = structured<Record<string, unknown>>(
            await agent.callTool({ name: "read_deck", arguments: { documentId: deckDocId } }),
          );
          return { ordinaryProp, ordinaryLanded, badProp, badLanded: JSON.stringify(read3) };
        },
        { withDeck: true },
      );

      expect(outcome.ordinaryProp.status).toBe("waiting");
      expect(outcome.ordinaryProp.unfoundCitations ?? []).toEqual([]);
      expect(outcome.ordinaryLanded).toContain("Take rows[:limit] from the list.");

      expect(outcome.badProp.status).toBe("waiting");
      if (files) {
        expect(outcome.badProp.unfoundCitations).toEqual(["[:missing-handle-999]"]);
        expect(outcome.badLanded).not.toContain("[:missing-handle-999]");
        expect(outcome.badLanded).toContain("The ferry carried 212,000 passengers");
      } else {
        expect(outcome.badProp.unfoundCitations ?? []).toEqual([]);
        expect(outcome.badLanded).toContain("[:missing-handle-999]");
      }
    },
    60_000,
  );

  // protects=4-space/tab indented lines, ordered continuations, indented blockquotes, and loose 4-space nested lists handle [:N.Mxx] and [cite:...] identically to main in propose_changes and create_mind without leaving literal handles or "[quote not found]" (#4392); fails_when=indented-code detection skips whole lines instead of only the loose files-path token catch
  it("handles real handles and [cite:...] tags on indented lines, loose lists, and blockquotes identically to main in propose_changes and create_mind", async () => {
    interface ShapeSnapshot {
      markdown: string;
      text: string;
      cites: { check: string; cite?: string }[];
      done?: string;
    }

    const collect = (files: boolean) =>
      runWithFilesMode(files, "en", async (agent, { core, folderId, mindId }) => {
        const created: Record<string, ShapeSnapshot> = {};
        const proposed: Record<string, ShapeSnapshot> = {};

        for (const [label, body] of INDENTED_CITATION_SHAPES) {
          const made = structured<{
            mindId: string;
            citations: { check: string; cite?: string }[];
          }>(
            await agent.callTool({
              name: "create_mind",
              arguments: { title: `Indent ${label}`, folderId, markdown: body },
            }),
          );
          const readCreated = structured<{ markdown: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
          );
          created[label] = {
            markdown: readCreated.markdown,
            text: withoutInertBrackets(
              readMind(await connectToMind(core, made.mindId)).textContent,
            ),
            cites: made.citations.map(({ check, cite }) => ({ check, cite })),
          };

          const snapBefore = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          const prop = structured<{
            status: string;
            citations: { check: string; cite?: string }[];
            done?: string;
          }>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: snapBefore.version,
                changes: [{ paragraph: "¶end+", text: body }],
              },
            }),
          );
          expect(prop.status, `propose_changes(${label}) files=${files}`).toBe("applied");
          const snap = (await core.readMindContents([mindId]))[0];
          if (snap) {
            const update = buildAcceptProposalsUpdate(snap);
            if (update) await core.applyMindUpdate(mindId, update);
          }
          const readProp = structured<{ markdown: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId } }),
          );
          proposed[label] = {
            markdown: readProp.markdown,
            text: withoutInertBrackets(readMind(await connectToMind(core, mindId)).textContent),
            cites: prop.citations.map(({ check, cite }) => ({ check, cite })),
            done: prop.done,
          };
        }
        return { created, proposed };
      });

    const onMain = await collect(false);
    const onFiles = await collect(true);

    for (const [label, , expectedTokens] of INDENTED_CITATION_SHAPES) {
      for (const [kind, filesSnap, mainSnap] of [
        ["create_mind", onFiles.created[label], onMain.created[label]],
        ["propose_changes", onFiles.proposed[label], onMain.proposed[label]],
      ] as const) {
        expect(filesSnap, `${kind}(${label})`).toBeDefined();
        expect(mainSnap, `${kind}(${label}) main`).toBeDefined();
        if (!filesSnap || !mainSnap) continue;
        expect(filesSnap.markdown, `${kind}(${label}) markdown`).toBe(mainSnap.markdown);
        expect(filesSnap.text, `${kind}(${label}) text`).toBe(mainSnap.text);
        expect(filesSnap.cites, `${kind}(${label}) citations`).toEqual(mainSnap.cites);
        expect(
          filesSnap.cites.map((c) => c.cite),
          `${kind}(${label}) tokens`,
        ).toEqual(expectedTokens);
        expect(filesSnap.text, `${kind}(${label}) no quote-not-found`).not.toContain(
          "[quote not found]",
        );
        expect(filesSnap.markdown, `${kind}(${label}) no quote-not-found md`).not.toContain(
          "[quote not found]",
        );
        for (const token of expectedTokens) {
          expect(filesSnap.text, `${kind}(${label}) stripped ${token}`).not.toContain(token);
        }
        if (kind === "propose_changes") {
          expect(filesSnap.done, `${kind}(${label}) done held`).toBeUndefined();
          expect(mainSnap.done, `${kind}(${label}) main done held`).toBeUndefined();
        }
      }
    }
  }, 90_000);

  // protects=a real [cite:<passageId>: quote] tag (on both paths) and a real minted short handle [:1.1xx] on indented lines and loose 4-space nested lists land as real Citations (never literal handles or "[quote not found]") while an indented code slice x = s[:end] stays untouched (#4392); fails_when=indented-code detection skips real handles or [cite:...] tags
  it("lands real [cite:...] quote tags and real minted handles on indented lines as Citations while keeping x = s[:end] literal", async () => {
    const collectInlineQuote = (files: boolean) =>
      runWithFilesMode(files, "en", async (agent, { core, folderId, mindId }) => {
        const passages = await core.findPassages({
          mindId,
          text: "212,000 passengers",
          scope: null,
        });
        const passageId = passages[0]?.passageId ?? "";
        expect(passageId).toBeTruthy();
        const quote = "In 2025, the municipal ferry carried 212,000 passengers.";
        const tag = `[cite:${passageId}: ${quote}]`;
        const body = [
          "Summary:",
          "",
          `    Ridership reached 212,000 ${tag}.`,
          "",
          `\tTab ridership reached 212,000 ${tag}.`,
          "",
          `- Decision A ${tag}`,
          `    - detail ${tag}`,
          "",
          `    - detail2 ${tag}`,
          "",
          "Example:",
          "",
          "    x = s[:end]",
        ].join("\n");

        const made = structured<{
          mindId: string;
          citations: { check: string; cite?: string }[];
        }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Real Quote Indent", folderId, markdown: body },
          }),
        );
        const createdDoc = readMind(await connectToMind(core, made.mindId));
        const createdRead = structured<{ markdown: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId: made.mindId } }),
        );

        const snapBefore = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        const prop = structured<{
          status: string;
          citations: { check: string; cite?: string }[];
        }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: snapBefore.version,
              changes: [{ paragraph: "¶end+", text: body }],
            },
          }),
        );
        expect(prop.status).toBe("applied");
        const snap = (await core.readMindContents([mindId]))[0];
        if (snap) {
          const update = buildAcceptProposalsUpdate(snap);
          if (update) await core.applyMindUpdate(mindId, update);
        }
        const proposedDoc = readMind(await connectToMind(core, mindId));
        const proposedRead = structured<{ markdown: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId } }),
        );

        return {
          createdCount: countCitationNodes(createdDoc),
          createdText: withoutInertBrackets(createdDoc.textContent),
          createdMarkdown: createdRead.markdown,
          proposedCount: countCitationNodes(proposedDoc),
          proposedText: withoutInertBrackets(proposedDoc.textContent),
          proposedMarkdown: proposedRead.markdown,
        };
      });

    const quoteMain = await collectInlineQuote(false);
    const quoteFiles = await collectInlineQuote(true);
    expect(quoteFiles.createdCount).toBe(5);
    expect(quoteFiles.proposedCount).toBe(5);
    expect(quoteFiles.createdCount).toBe(quoteMain.createdCount);
    expect(quoteFiles.proposedCount).toBe(quoteMain.proposedCount);
    expect(quoteFiles.createdText).toBe(quoteMain.createdText);
    expect(quoteFiles.proposedText).toBe(quoteMain.proposedText);
    expect(quoteFiles.createdText).toContain("x = s[:end]");
    expect(quoteFiles.proposedText).toContain("x = s[:end]");
    expect(quoteFiles.createdText).not.toContain("[cite:");
    expect(quoteFiles.createdText).not.toContain("[quote not found]");
    expect(quoteFiles.proposedText).not.toContain("[cite:");
    expect(quoteFiles.proposedText).not.toContain("[quote not found]");

    // Real minted short handle [:1.1xx] from read_passages(cited: true) on indented lines and loose nested lists.
    const realHandleResult = await runWithFilesMode(
      false,
      "en",
      async (agent, { core, folderId, mindId }) => {
        const docs = await core.listDocuments();
        const ferryDocId = docs[0]?.id ?? "";
        expect(ferryDocId).toBeTruthy();
        const read = structured<{ passages: { text: string }[] }>(
          await agent.callTool({
            name: "read_passages",
            arguments: { documentId: ferryDocId, cited: true },
          }),
        );
        const handleMatch = /\[:\d+\.\d+[a-z]{2}\]/.exec(
          read.passages.map((p) => p.text).join("\n"),
        );
        const realHandle = handleMatch?.[0] ?? "";
        expect(realHandle).toBeTruthy();

        const body = [
          "Summary:",
          "",
          `    Ridership reached 212,000 ${realHandle}.`,
          "",
          `\tTab ridership reached 212,000 ${realHandle}.`,
          "",
          `- Decision A ${realHandle}`,
          `    - detail ${realHandle}`,
          "",
          `    - detail2 ${realHandle}`,
          "",
          "Example:",
          "",
          "    x = s[:end]",
        ].join("\n");

        const made = structured<{ mindId: string; citations: { check: string }[] }>(
          await agent.callTool({
            name: "create_mind",
            arguments: { title: "Real Handle Indent", folderId, markdown: body },
          }),
        );
        const createdDoc = readMind(await connectToMind(core, made.mindId));

        const snapBefore = structured<{ version: string }>(
          await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
        );
        const prop = structured<{ status: string; citations: { check: string }[] }>(
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: snapBefore.version,
              changes: [{ paragraph: "¶end+", text: body }],
            },
          }),
        );
        expect(prop.status).toBe("applied");
        const snap = (await core.readMindContents([mindId]))[0];
        if (snap) {
          const update = buildAcceptProposalsUpdate(snap);
          if (update) await core.applyMindUpdate(mindId, update);
        }
        const proposedDoc = readMind(await connectToMind(core, mindId));
        return {
          realHandle,
          createdCount: countCitationNodes(createdDoc),
          createdText: withoutInertBrackets(createdDoc.textContent),
          createdUnknown: made.citations.filter((c) => c.check !== "found").length,
          proposedCount: countCitationNodes(proposedDoc),
          proposedText: withoutInertBrackets(proposedDoc.textContent),
          proposedUnknown: prop.citations.filter((c) => c.check !== "found").length,
        };
      },
    );

    expect(realHandleResult.createdUnknown).toBe(0);
    expect(realHandleResult.proposedUnknown).toBe(0);
    expect(realHandleResult.createdCount).toBe(5);
    expect(realHandleResult.proposedCount).toBe(5);
    expect(realHandleResult.createdText).toContain("x = s[:end]");
    expect(realHandleResult.proposedText).toContain("x = s[:end]");
    expect(realHandleResult.createdText).not.toContain(realHandleResult.realHandle);
    expect(realHandleResult.proposedText).not.toContain(realHandleResult.realHandle);
    expect(realHandleResult.createdText).not.toContain("[quote not found]");
    expect(realHandleResult.proposedText).not.toContain("[quote not found]");
  }, 90_000);
});
