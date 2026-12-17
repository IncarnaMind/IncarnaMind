/**
 * A Note's old path in a conversation's mirrored files is not kept, so a Document that later takes
 * that path, after the Note is renamed or beside it under the same name, is quoted as itself and a
 * quote of the Note's words there is never Supported (#4392).
 */
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

const turnEnded = (core: Core, start: NoteRequestStart): Promise<NoteTurnEvent> => {
  if (start.kind !== "started" && start.kind !== "sent") throw new Error(start.kind);
  const { turnId } = start;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Turn ${turnId} did not end`)), 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (event.turnId !== turnId || !["landed", "failed", "stopped"].includes(event.state)) return;
      clearTimeout(timer);
      off();
      resolve(event);
    });
  });
};

describe("a Note's old path in a conversation's files (#4392)", () => {
  // protects=a Document laid out at the path a renamed Note had is quoted as that Document, and the Note's words quoted there are never Supported; fails_when=a Note's old path is remembered and a quote there is cited as the Note, or the Note's words are confirmed against the Document now at its path
  it.each([
    ["renamed", true],
    ["moved aside by a Document of the same name", false],
  ])("never cites a Document at the path of a Note %s as that Note", async (_how, rename) => {
    const noteWords = "The night ferry leaves at 23:40.";
    const docWords = "The morning ferry leaves at 06:15.";
    const oldPath = "library/Harbour/Ferry timetable.txt";
    let turn = 0;
    let firstIndex = "";
    let secondIndex = "";
    let report: { marked: number; unconfirmed: number[] } | undefined;

    const act = async (agent: Agent, request: RunRequest, folder: string): Promise<RunEnd> => {
      turn += 1;
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      if (turn === 1) {
        firstIndex = index;
        return { kind: "finished", reply: "Read." };
      }
      secondIndex = index;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const batch = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const [fromNote, fromDoc] = batch.sentences;
      report = structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: batch.task,
            results: [
              {
                n: fromNote?.n,
                verdict: "supported",
                cites: [{ file: oldPath, quote: noteWords }],
              },
              { n: fromDoc?.n, verdict: "supported", cites: [{ file: oldPath, quote: docWords }] },
            ],
          },
        }),
      );
      return { kind: "finished", reply: "Checked." };
    };

    const conversationsDir = await createTempDataFolder();
    const folderOf = async (key: string) => {
      const dir = join(conversationsDir, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      folder: folderOf,
      purge: async () => true,
      async run(request) {
        const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
        try {
          return await act(
            agent,
            request,
            request.conversation ? await folderOf(request.conversation.key) : conversationsDir,
          );
        } finally {
          await agent.close?.().catch(() => undefined);
        }
      },
    };
    const store = createConversationFilesStore({
      folderOf,
      conversationsRoot: () => conversationsDir,
      stateFile: join(await createTempDataFolder(), "conversation-files-dirs.json"),
    });
    const { core } = await startAgentsCore(
      checkingModel({}),
      { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
      { modelSetUp: false },
    );
    try {
      core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Old Path Agent",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
      const timetable = await core.createMind({ title: "Ferry timetable", folderId: folder.id });
      const timetableClient = await connectToMind(core, timetable.id);
      writeMind(timetableClient, [note(noteWords)]);
      await timetableClient.settled();
      timetableClient.doc.destroy();

      const asking = await core.createMind({ title: "Crossing check", folderId: folder.id });
      const client = await connectToMind(core, asking.id);
      writeMind(client, [note(noteWords), note(docWords)]);
      await client.settled();

      const first = await core.askInNote({
        mindId: asking.id,
        pairingId: pairing.id,
        words: "Read the timetable.",
      });
      expect((await turnEnded(core, first)).state).toBe("landed");
      expect(firstIndex).toContain(`- ${oldPath} |`);

      if (rename) await core.renameMind(timetable.id, "Ferry timetable, winter");
      const source = await createSourceFolder();
      const [doc] = await addAndProcess(core, [
        await writeSourceFile(source, "Ferry timetable.md", docWords),
      ]);
      if (!doc) throw new Error("The Document was not added");
      await core.assignDocumentGroup(doc.id, folder.id);

      const second = await core.askInNote({
        mindId: asking.id,
        pairingId: pairing.id,
        conversationId: first.kind === "started" ? first.conversationId : null,
        words: "Check both sentences.",
      });
      expect((await turnEnded(core, second)).state).toBe("landed");
      expect(secondIndex).toMatch(
        /^- library\/Harbour\/Ferry timetable\.txt \| Ferry timetable \| markdown \|/m,
      );
      if (!rename) {
        expect(secondIndex).toContain("- library/Harbour/Ferry timetable (2).txt |");
      }
      expect(report?.unconfirmed).toEqual([1]);

      const marks = claimSpans(readMind(client), null);
      expect(marks[0]?.check?.state).not.toBe("supported");
      expect(marks[1]?.check?.state).toBe("supported");
      expect(marks[1]?.check?.parts?.[0]?.evidence[0]?.documentId).toBe(doc.id);
      client.doc.destroy();
    } finally {
      await core.close();
    }
  });
});
