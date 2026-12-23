import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import { createConversationCopyNames } from "../../src/core/agents/conversationFilesCopyNames";
import { lookupConversationFile } from "../../src/core/agents/conversationFilesPaths";
import { planConversationFiles } from "../../src/core/agents/conversationFilesPlan";
import { cleanConversationText } from "../../src/core/agents/conversationFilesReply";
import { nextCleanDelta } from "../../src/core/agents/replyWritingTypes";
import { ALL_SHARED_ID, type NoteDraftEvent, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const doc = (id: string, name: string, kind: "xlsx" | "pdf" | "text", folderId: string) => ({
  id,
  name,
  kind,
  folderId,
  contentHash: `h-${id}`,
  contentKey: `k-${id}`,
  size: 1_000,
});

function cleanerOf(wrote: { asked?: string; note?: string } = {}) {
  const plan = planConversationFiles({
    folders: [
      { id: "f-a", name: "Ops", parentId: null },
      { id: "f-b", name: "Plans", parentId: null },
    ],
    documents: [
      doc("sales", "门店销售与库存2026", "xlsx", "f-a"),
      doc("review", "Q3 Review", "pdf", "f-a"),
      doc("old-review", "Old Q3 Review", "text", "f-a"),
      doc("log", "server log", "text", "f-a"),
      doc("budget-a", "Budget", "xlsx", "f-a"),
      doc("budget-b", "Budget", "pdf", "f-b"),
      doc("plan-a", "Plan: May", "pdf", "f-a"),
      doc("plan-b", "Plan? May", "pdf", "f-b"),
    ],
    notes: [{ id: "n-1", title: "Board minutes", folderId: "f-b", contentKey: "k-n", size: 100 }],
    unreadyDocuments: [],
    notSharedCount: 0,
    nothingShared: false,
  });
  const names = createConversationCopyNames({
    saved: () => ({ plan, bindings: new Map(), mindId: "own" }),
    fileNames: () =>
      new Map([
        ["review", "Q3 Review.pdf"],
        ["log", "server log.txt"],
      ]),
    asked: (_conversation, words) => wrote.asked?.includes(words) === true,
    noteText: () => wrote.note ?? "",
  });
  const clean = cleanConversationText(
    {
      libraryDir: () => plan.libraryDir,
      copyNames: names.of,
      lookup: (_conversation, rawPath, options) => lookupConversationFile(plan, rawPath, options),
    },
    "conv",
  );
  if (!clean) throw new Error("No cleaner");
  return clean;
}

const RENAMED: readonly [string, string][] = [
  ["门店销售与库存2026.txt，销售表第82行", "门店销售与库存2026，销售表第82行"],
  ["数据来自门店销售与库存2026.txt。", "数据来自门店销售与库存2026。"],
  ["来源：《门店销售与库存2026.txt》第3页", "来源：《门店销售与库存2026》第3页"],
  ["See Q3 Review.txt, page 3.", "See Q3 Review, page 3."],
  ["See Q3 Review.txt:101 and (Q3 Review.txt#L4-L9).", "See Q3 Review and (Q3 Review)."],
  ["**Q3 Review.txt** and `Q3 Review.txt` say so.", "**Q3 Review** and Q3 Review say so."],
  [
    "From [Q3 Review.txt](Q3%20Review.txt) and [p. 3](<Q3 Review.txt>).",
    "From Q3 Review and p. 3.",
  ],
  ["As in Board minutes.txt.", "As in Board minutes."],
  ["Budget.txt has both.", "Budget has both."],
];

const KEPT: readonly string[] = [
  "The server log.txt file has it.",
  "Save it as summary.txt.",
  "In Old Q3 Review.txt there is more.",
  "Not PreQ3 Review.txt, nor https://example.com/Q3 Review.txt.",
  "Plan_ May.txt could be either.",
  "```\ncat Q3 Review.txt\n```",
  "Q3 Review.txtx",
];

describe("the names of a conversation's copies (#5080)", () => {
  it.each(RENAMED)("shows the file's own name for %s", (raw, shown) => {
    expect(cleanerOf()(raw, true)).toBe(shown);
  });

  it.each(KEPT)("leaves %s as it is", (raw) => {
    expect(cleanerOf()(raw, true)).toBe(raw);
  });

  it("leaves a name the User wrote, in a request or in the Note", () => {
    const raw = "Q3 Review.txt is on page 3 of 门店销售与库存2026.txt.";
    const kept = "Q3 Review.txt is on page 3 of 门店销售与库存2026.";
    expect(cleanerOf({ asked: "write Q3 Review.txt for me" })(raw, true)).toBe(kept);
    expect(cleanerOf({ note: "Send Q3 Review\\.txt on Friday" })(raw, true)).toBe(kept);
  });

  it("never shows a copy's name while the text arrives, at any split", () => {
    for (const [raw, shown] of [...RENAMED, ...KEPT.map((each) => [each, each] as const)]) {
      for (const size of [1, 2, 5]) {
        const clean = cleanerOf();
        const entry = { chunks: [] as string[], emittedText: "" };
        let streamed = "";
        for (let at = 0; at < raw.length; at += size) {
          const chunk = raw.slice(at, at + size);
          entry.chunks.push(chunk);
          streamed += nextCleanDelta(entry, chunk, clean);
          expect(shown.startsWith(streamed), `${JSON.stringify(streamed)} of ${shown}`).toBe(true);
        }
      }
    }
  });

  it("replies, and writes into this Note, another and a new one, with the files' own names", async () => {
    const base = await mkdtemp(join(tmpdir(), "im-copy-names-"));
    tempDirs.push(base);
    const convRoot = join(base, "conversations");
    const folderFor = async (key: string) => {
      const dir = join(convRoot, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    await mkdir(convRoot, { recursive: true });
    const said = "From 门店销售.txt, row 82, Municipal-Review.txt, page 3, and notes.txt.";
    const shown = "From 门店销售, row 82, Municipal-Review, page 3, and notes.txt.";
    let other = "";
    const results: string[] = [];
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => true,
      folder: folderFor,
      purge: async () => true,
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const say = (deltas: readonly string[]) => {
          let text = "";
          for (const delta of deltas) {
            text += delta;
            request.progress?.({ kind: "said", text, delta });
          }
          return { kind: "finished", reply: text } as const;
        };
        try {
          if (request.prompt.includes("Write turn")) {
            return say(["<<note ¶0+>>\nFrom 门店", "销售.t", said.slice(said.indexOf("xt, row"))]);
          }
          if (request.prompt.includes("Tools turn")) {
            for (const [name, args] of [
              ["propose_changes", { mindId: other, changes: [{ paragraph: "¶0+", text: said }] }],
              ["create_mind", { title: "On Municipal-Review.txt", markdown: said }],
            ] as const) {
              results.push(resultText(await agent.callTool({ name, arguments: args })));
            }
            return say(["Done."]);
          }
          return say([...said]);
        } finally {
          await agent.close();
        }
      },
    };
    const { core } = await startAgentsCore(checkingModel({}), {
      ownAi,
      conversationFilesStore: createConversationFilesStore({
        folderOf: folderFor,
        conversationsRoot: () => convRoot,
        stateFile: join(base, "state.json"),
      }),
    });
    core.on("consent.requested", (req) => {
      void core.respondToConsent(req.requestId, true);
    });
    await core.setAgentsEnabled(true);
    const events: NoteTurnEvent[] = [];
    const drafted: string[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));
    core.on("agents.noteDraft", (event: NoteDraftEvent) => {
      if (event.kind === "delta") {
        for (const part of event.parts) drafted.push(part.textDelta ?? "");
      }
    });
    const folder = await core.createLibraryGroup({ name: "Ops", description: "" });
    const src = await createSourceFolder();
    const added = await addAndProcess(core, [
      await writeSourceFile(src, "Municipal-Review.md", "Revenue grew 12% in Q3."),
      await writeSourceFile(src, "门店销售.csv", "门店,销售\n静安,82\n"),
      await writeSourceFile(src, "notes.txt", "Call the depot on Friday."),
    ]);
    for (const each of added) await core.assignDocumentGroup(each.id, folder.id);
    const { pairing } = await core.connectAgent({
      name: "Test Agent",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const mind = await core.createMind({ title: "Target Note", folderId: folder.id });
    other = (await core.createMind({ title: "Other Note", folderId: folder.id })).id;
    const ask = async (words: string) => {
      const start = await core.askInNote({ mindId: mind.id, pairingId: pairing.id, words });
      if (start.kind !== "started") throw new Error(start.kind);
      await expect
        .poll(() => events.find((e) => e.turnId === start.turnId && e.state !== "working")?.state)
        .toBe("landed");
      return events.filter((e) => e.turnId === start.turnId).map((e) => e.reply ?? "");
    };
    const textOf = async (mindId: string) => {
      const client = await connectToMind(core, mindId);
      await client.settled();
      return readMind(client).textContent;
    };

    const replies = await ask("Question turn: what grew?");
    expect(replies.at(-1)).toBe(shown);
    for (const each of replies) expect(shown.startsWith(each)).toBe(true);

    await ask("Write turn: summarise into this note.");
    expect(drafted.join("")).toBe(shown);
    expect(await textOf(mind.id)).toContain(shown);

    await ask("Tools turn: write it into the other note and a new one.");
    expect(results).toHaveLength(2);
    expect(await textOf(other), results[0]).toContain(shown);
    const made: { mindId: string; title: string } = JSON.parse(results[1] ?? "{}");
    expect(made.title).toBe("On Municipal-Review");
    expect(await textOf(made.mindId)).toContain(shown);
  });
});
