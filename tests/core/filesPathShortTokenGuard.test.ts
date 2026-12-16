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
import { ALL_SHARED_ID } from "../../src/core";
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

/** 12 ordinary-text shapes that must stay byte-identical to main on the files path. */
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

const ALL_GUARDED_SHAPES = [...ORDINARY_SHAPES, ...SAFE_SHAPES];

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
  it("lands all 12 ordinary-text shapes and 21 already-safe shapes byte-for-byte as on main in propose_changes and create_mind", async () => {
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

    expect(ALL_GUARDED_SHAPES).toHaveLength(33);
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
});
