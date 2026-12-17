/**
 * A Document that changes while a request runs, on the conversation-files path (#4392): the
 * request goes on, its Check lays the new version out and names its file, and the next report
 * confirms a quote whose words are in the version laid out now, whether or not the program opened
 * it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  buildSyntheticLibrary,
  type FileSnapshot,
  filesWritten,
  snapshotFiles,
} from "../helpers/conversationFilesScale";
import { filesUnder } from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}
type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
interface Reported {
  marked: number;
  unconfirmed: number[];
  next?: string;
  task?: string;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

type Moment = "before the plan" | "as the write starts" | "during the write";
/** A change made once, at one moment of the next layout, as the User might make it then. */
interface During {
  moment?: Moment;
  change?: (() => Promise<unknown>) | undefined;
  done?: Promise<unknown>;
  /** What was written into the conversation's folder once the change was made. */
  writtenAfter: string[];
}

const TIDES = "Spring tides happen twice a month.";
const FIRST = `${TIDES}\n\nThe harbour opens at dawn.\n`;
const EDITED = `${TIDES}\n\nThe harbour now opens at noon.\n`;
const EDITED_AGAIN = `${TIDES}\n\nThe harbour now opens at dusk.\n`;
const WORDS_GONE = "Neap tides follow a week later.\n\nThe harbour now opens at noon.\n";

async function setup(
  act: (agent: Agent, request: RunRequest, folder: string) => Promise<RunEnd>,
  inFolder = false,
) {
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
        const dir = request.conversation
          ? await folderOf(request.conversation.key)
          : conversationsDir;
        return await act(agent, request, dir);
      } finally {
        await agent.close?.().catch(() => undefined);
      }
    },
  };
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
  });
  const reads = { count: 0 };
  const during: During = { writtenAfter: [] };
  const fire = (moment: Moment) => {
    const change = during.moment === moment ? during.change : undefined;
    if (!change) return undefined;
    during.change = undefined;
    during.done = change();
    return during.done;
  };
  const resolveTarget = base.resolveTarget;
  const store: ConversationFilesAdapter = {
    ...base,
    ...(resolveTarget && {
      async resolveTarget(key: string) {
        await fire("before the plan");
        return resolveTarget(key);
      },
    }),
    async sync(key, items, renderIndex, dir, nowMs, bindings) {
      await fire("as the write starts");
      const counted = items.map((item) => {
        const paged = item.readContentInPages;
        return {
          ...item,
          readContent: () => {
            reads.count += 1;
            void fire("during the write");
            const text = item.readContent();
            if (during.done) during.writtenAfter.push(text);
            return text;
          },
          ...(paged && {
            readContentInPages: async (pace: Parameters<typeof paged>[0]) => {
              reads.count += 1;
              void fire("during the write");
              const text = await paged(pace);
              // One the source reads at once is read with `readContent`, which counts it.
              if (text === undefined) reads.count -= 1;
              else if (text !== null && during.done) during.writtenAfter.push(text);
              return text;
            },
          }),
        };
      });
      const synced = await base.sync(key, counted, renderIndex, dir, nowMs, bindings);
      await during.done;
      return synced;
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const folder = inFolder
    ? await core.createLibraryGroup({ name: "Harbour", description: "" })
    : null;
  const second = inFolder
    ? await core.createLibraryGroup({ name: "Shore", description: "" })
    : null;
  const { pairing } = await core.connectAgent({
    name: "Agent",
    client: "claude-code",
    folderIds: folder && second ? [folder.id, second.id] : [ALL_SHARED_ID],
    propose: true,
  });
  return {
    core,
    dataDir,
    events,
    reads,
    during,
    conversationsDir,
    pairingId: pairing.id,
    folderId: folder?.id ?? null,
    secondFolderId: second?.id ?? null,
  };
}

function turnEnded(core: Core, start: NoteRequestStart, events: NoteTurnEvent[]) {
  if (start.kind !== "started" && start.kind !== "sent") throw new Error(start.kind);
  const done = (event: NoteTurnEvent) => event.turnId === start.turnId && event.state !== "working";
  const seen = events.find(done);
  if (seen) return Promise.resolve(seen);
  return new Promise<NoteTurnEvent>((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (!done(event)) return;
      off();
      resolve(event);
    });
  });
}

/** Changes a Document's file and waits until the Library has read the new version. */
async function editDocument(core: Core, path: string, documentId: string, text: string) {
  const before = (await core.listDocuments()).find((each) => each.id === documentId)?.contentHash;
  await writeFile(path, text, "utf8");
  await core.reconcileDocuments();
  await waitForDocuments(core, (docs) => {
    const now = docs.find((each) => each.id === documentId);
    expect(now?.status).toBe("ready");
    expect(now?.contentHash).not.toBe(before);
  });
}

describe("a Document that changes while a request runs, on the conversation-files path (#4392)", () => {
  // protects=a Document edited between the AI's read and its Check, once or twice, is laid out again for the same request and the Check names its file to read again; the next report confirms words that are in both, and never words the new version lost; an edit between two Checks does the same for the second (#4392); fails_when=the Check tells the AI to read with read_passages, which a Note's conversation doesn't offer, or leaves the old version laid out, or confirms a quote whose words the new version lost
  it.each([
    { name: "edited once between the read and the Check", edits: [EDITED], confirms: true },
    {
      name: "edited after its file was laid out, before the read",
      edits: [EDITED],
      confirms: true,
      beforeRead: true,
    },
    {
      name: "edited twice between the read and the Check",
      edits: [EDITED, EDITED_AGAIN],
      confirms: true,
    },
    { name: "edited so the quoted words are gone", edits: [WORDS_GONE], confirms: false },
    {
      name: "edited between two Checks",
      edits: [EDITED],
      confirms: true,
      betweenChecks: true,
    },
  ])("$name", async ({ edits, confirms, betweenChecks, beforeRead }) => {
    const source = await createSourceFolder();
    const sourcePath = await writeSourceFile(source, "Tides.md", FIRST);
    let documentId = "";
    let core: Core | null = null;
    const seen: { reports: Reported[]; readBefore: string; readAfter: string; path: string } = {
      reports: [],
      readBefore: "",
      readAfter: "",
      path: "",
    };
    const env = await setup(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      seen.path = /^- (library\/[^|]*Tides\.txt) \|/m.exec(index)?.[1]?.trim() ?? "";
      for (const text of beforeRead ? edits : []) {
        if (!core) throw new Error("No core");
        await editDocument(core, sourcePath, documentId, text);
      }
      seen.readBefore = await readFile(join(folder, seen.path), "utf8");
      const report = async (task: string, n: number) =>
        structured<Reported>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task,
              results: [{ n, verdict: "supported", cites: [{ file: seen.path, quote: TIDES }] }],
            },
          }),
        );
      const draw = async () =>
        structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
      let task = await draw();
      if (betweenChecks) {
        const first = task.sentences[0];
        if (!first) throw new Error("No sentence to check");
        seen.reports.push(await report(task.task, first.n));
      }
      for (const text of beforeRead ? [] : edits) {
        if (!core) throw new Error("No core");
        await editDocument(core, sourcePath, documentId, text);
      }
      if (betweenChecks) task = await draw();
      const target = task.sentences.find((each) => each.text.includes("tides"));
      if (!target) throw new Error(`No sentence about tides: ${JSON.stringify(task)}`);
      const moved = await report(task.task, target.n);
      seen.reports.push(moved);
      seen.readAfter = await readFile(join(folder, seen.path), "utf8");
      seen.reports.push(await report(moved.task ?? task.task, target.n));
      return { kind: "finished", reply: "Checked." };
    });
    core = env.core;
    try {
      const [doc] = await addAndProcess(env.core, [sourcePath]);
      if (!doc) throw new Error("No Document");
      documentId = doc.id;
      const mind = await env.core.createMind({ title: "Tides" });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [
        ...(betweenChecks ? [note("The harbour opens at dawn.")] : []),
        note("Spring tides happen twice a month."),
      ]);
      await client.settled();
      client.doc.destroy();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairingId,
        words: "Check the Note.",
      });
      expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");

      expect(seen.readBefore).toContain("opens at dawn");
      const [moved, again] = seen.reports.slice(betweenChecks ? 1 : 0);
      if (betweenChecks) expect(seen.reports[0]?.marked).toBe(1);
      expect(moved?.marked).toBe(0);
      expect(moved?.next ?? "").toContain(seen.path);
      expect(moved?.next ?? "").not.toContain("cited: true");
      expect(seen.readAfter).toContain((edits.at(-1) ?? "").split("\n\n")[1]?.trim() ?? "");
      expect(again?.marked).toBe(1);
      expect(again?.unconfirmed).toHaveLength(confirms ? 0 : 1);
    } finally {
      await env.core.close();
    }
  });
});

describe("a Document that leaves reach while a request runs, on the conversation-files path (#4392)", () => {
  // protects=when the only Document a conversation's files held is deleted or unshared between the AI's read and its Check, the Check says it was deleted or is no longer shared, not that the Note has no Documents yet (#4392); fails_when=the refusal says the Folder has no Documents to check against, as if the User never added any
  it.each([
    { how: "deleted" as const, says: "Deleted while you worked: “Tides”." },
    { how: "unshared" as const, says: "No longer shared with you: “Tides”." },
  ])("says the only Document was $how", async ({ how, says }) => {
    const source = await createSourceFolder();
    const sourcePath = await writeSourceFile(source, "Tides.md", FIRST);
    let documentId = "";
    let core: Core | null = null;
    const seen = { refusal: "" };
    const env = await setup(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const path = /^- (library\/[^|]*Tides\.txt) \|/m.exec(index)?.[1]?.trim() ?? "";
      await readFile(join(folder, path), "utf8");
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      if (!core) throw new Error("No core");
      if (how === "deleted") await core.deleteDocument(documentId);
      else await core.assignDocumentGroup(documentId, null);
      const target = task.sentences[0];
      if (!target) throw new Error("No sentence");
      const raw = await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: task.task,
          results: [{ n: target.n, verdict: "supported", cites: [{ file: path, quote: TIDES }] }],
        },
      });
      const { isError, content } = raw as { isError?: boolean; content?: { text?: string }[] };
      if (isError) seen.refusal = content?.[0]?.text ?? "";
      return { kind: "finished", reply: "Checked." };
    }, true);
    core = env.core;
    try {
      const [doc] = await addAndProcess(env.core, [sourcePath]);
      if (!doc) throw new Error("No Document");
      documentId = doc.id;
      if (env.folderId) await env.core.assignDocumentGroup(doc.id, env.folderId);
      const mind = await env.core.createMind({
        title: "Tides",
        ...(env.folderId && { folderId: env.folderId }),
      });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note("Spring tides happen twice a month.")]);
      await client.settled();
      client.doc.destroy();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairingId,
        words: "Check the Note.",
      });
      expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");
      expect(seen.refusal).toContain(says);
      expect(seen.refusal).not.toContain("no Documents to check it against.");
    } finally {
      await env.core.close();
    }
  });
});

describe("the only Document unshared while the Check lays it out again (#4392)", () => {
  // protects=when the only Document is taken out of the Note's Folder while report_check lays the conversation's files out again, the next page it draws after the layout says that Document is no longer shared and that the note has none left (#4392); fails_when=the refusal says there are no Documents to check this note against yet
  it.each(MOMENTS_IN_THE_CALL)("$moment", async ({ moment }) => {
    const source = await createSourceFolder();
    const sourcePath = await writeSourceFile(source, "Tides.md", FIRST);
    let documentId = "";
    let core: Core | null = null;
    const seen = { said: "", laidOut: 0 };
    const env = await setup(async (agent, request, folder) => {
      if (!core) throw new Error("No core");
      const ready = core;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      const path = /^- (library\/[^|]*Tides\.txt) \|/m.exec(index)?.[1]?.trim() ?? "";
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      await editDocument(ready, sourcePath, documentId, EDITED);
      const reads = env.reads.count;
      env.during.moment = moment;
      env.during.change = () => ready.assignDocumentGroup(documentId, null);
      const target = task.sentences[0];
      if (!target) throw new Error("No sentence");
      const raw = (await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: task.task,
          results: [{ n: target.n, verdict: "supported", cites: [{ file: path, quote: TIDES }] }],
        },
      })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: Reported };
      seen.laidOut = env.reads.count - reads;
      seen.said = raw.isError
        ? (raw.content?.[0]?.text ?? "")
        : (raw.structuredContent?.next ?? "");
      return { kind: "finished", reply: "Checked." };
    }, true);
    core = env.core;
    try {
      const [doc] = await addAndProcess(env.core, [sourcePath]);
      if (!doc || !env.folderId) throw new Error("No Document");
      documentId = doc.id;
      await env.core.assignDocumentGroup(doc.id, env.folderId);
      const mind = await env.core.createMind({ title: "Tides", folderId: env.folderId });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note(TIDES), note("The harbour opens at dawn.")]);
      await client.settled();
      client.doc.destroy();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairingId,
        words: "Check the Note.",
      });
      expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");
      expect(seen.laidOut).toBeGreaterThan(0);
      // The next page is drawn after the layout, from a Folder that no longer holds the Document.
      expect(seen.said).toContain(
        "No longer shared with you: “Tides”. This note has no Documents left to check it against; tell the User.",
      );
      expect(seen.said).not.toContain("no Documents to check it against");
    } finally {
      await env.core.close();
    }
  });
});

const MOMENTS_IN_THE_CALL = [
  { moment: "as the write starts" as const },
  { moment: "during the write" as const },
];

const LEDGER = "The ledger closes at six.";
const LEDGER_EDITED = `${LEDGER}\n\nThe ledger now balances weekly.\n`;
const MOMENTS: readonly Moment[] = ["before the plan", "as the write starts", "during the write"];

describe("a changed Document that leaves reach while the Check lays it out again (#4392)", () => {
  // protects=a Document unshared or deleted while a report lays the conversation's files out again is not named as a file to read, says why it can't be checked, and leaves no copy once the reach watcher has passed; a Document still shared is still named and confirmed (#4392); fails_when=the report names the path of a copy the program may no longer read, or fails with a general error, or says the Note has no Documents yet
  it.each(
    (["unshared", "deleted", "its Folder unshared from the program"] as const).flatMap((how) =>
      MOMENTS.flatMap((moment) => [false, true].map((otherStays) => ({ how, moment, otherStays }))),
    ),
  )(
    "$how $moment (another Document still shared: $otherStays)",
    async ({ how, moment, otherStays }) => {
      const source = await createSourceFolder();
      const tidesPath = await writeSourceFile(source, "Tides.md", FIRST);
      const ledgerPath = await writeSourceFile(source, "Ledger.md", `${LEDGER}\n`);
      const ids = { tides: "", ledger: "" };
      let core: Core | null = null;
      const seen = {
        reports: [] as Reported[],
        paths: { tides: "", ledger: "" },
        ns: { tides: 0, ledger: 0 },
        refused: "",
      };
      const env = await setup(async (agent, request, folder) => {
        if (!core) throw new Error("No core");
        const ready = core;
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
        const pathOf = (name: string) =>
          new RegExp(`^- (library/[^|]*${name}\\.txt) \\|`, "m").exec(index)?.[1]?.trim() ?? "";
        seen.paths = { tides: pathOf("Tides"), ledger: pathOf("Ledger") };
        const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
        );
        const tides = task.sentences.find((each) => each.text.includes("tides"));
        const ledger = task.sentences.find((each) => each.text.includes("ledger"));
        if (!tides || !ledger) throw new Error(`Sentences missing: ${JSON.stringify(task)}`);
        seen.ns = { tides: tides.n, ledger: ledger.n };
        await editDocument(ready, tidesPath, ids.tides, EDITED);
        if (otherStays) await editDocument(ready, ledgerPath, ids.ledger, LEDGER_EDITED);
        env.during.moment = moment;
        env.during.change = () =>
          how === "deleted"
            ? ready.deleteDocument(ids.tides)
            : how === "unshared"
              ? ready.assignDocumentGroup(ids.tides, null)
              : ready.updateAgent(env.pairingId, { folderIds: [env.folderId ?? ""] });
        const report = async (taskId: string) =>
          structured<Reported>(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: taskId,
                results: [
                  {
                    n: tides.n,
                    verdict: "supported",
                    cites: [{ file: seen.paths.tides, quote: TIDES }],
                  },
                  {
                    n: ledger.n,
                    verdict: "supported",
                    cites: [{ file: seen.paths.ledger, quote: LEDGER }],
                  },
                ],
              },
            }),
          );
        const moved = await report(task.task);
        seen.reports.push(moved);
        if (otherStays && how === "its Folder unshared from the program") {
          // Its Search scope now reaches past what the program may read: the Check stops there.
          const raw = (await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: moved.task ?? task.task, results: [] },
          })) as { isError?: boolean; content?: { text?: string }[] };
          seen.refused = raw.isError ? (raw.content?.[0]?.text ?? "") : "";
        } else if (otherStays) seen.reports.push(await report(moved.task ?? task.task));
        return { kind: "finished", reply: "Checked." };
      }, true);
      core = env.core;
      try {
        const [tides, ledger] = await addAndProcess(env.core, [tidesPath, ledgerPath]);
        if (!tides || !ledger || !env.folderId) throw new Error("No Documents");
        ids.tides = tides.id;
        ids.ledger = ledger.id;
        await env.core.assignDocumentGroup(ledger.id, env.folderId);
        // Taken from the program by its sharing settings, the cited Document sits in its own Folder.
        await env.core.assignDocumentGroup(
          tides.id,
          how === "its Folder unshared from the program" ? env.secondFolderId : env.folderId,
        );
        // Its Search scope holds both shared Folders, so the cited Document can sit in the second.
        const mind = await env.core.createMind({
          title: "Harbour",
          folderId: env.folderId,
          ...(how === "its Folder unshared from the program" && {
            scope: {
              folderIds: [env.folderId, env.secondFolderId ?? ""],
              tagIds: [],
              documentIds: [],
            },
          }),
        });
        const client = await connectToMind(env.core, mind.id);
        writeMind(client, [note(TIDES), note(LEDGER)]);
        await client.settled();
        client.doc.destroy();
        const start = await env.core.askInNote({
          mindId: mind.id,
          pairingId: env.pairingId,
          words: "Check the Note.",
        });
        expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");

        const [moved, again] = seen.reports;
        expect(seen.paths.tides).not.toBe("");
        expect(moved?.next ?? "").not.toContain(seen.paths.tides);
        expect(moved?.next ?? "").toContain(
          how === "deleted"
            ? "Deleted while you worked: “Tides”."
            : "No longer shared with you: “Tides”.",
        );
        expect(moved?.next ?? "").not.toContain("no Documents");
        if (moment === "before the plan") {
          expect(env.during.writtenAfter.filter((text) => text.includes("opens at noon"))).toEqual(
            [],
          );
        }
        if (otherStays) {
          expect(moved?.next ?? "").toContain(seen.paths.ledger);
          if (how === "its Folder unshared from the program") {
            expect(seen.refused).toContain("outside the Folders shared with this agent");
          } else {
            expect(again?.marked).toBe(2);
            expect(again?.unconfirmed ?? []).not.toContain(seen.ns.ledger);
          }
        }
        await expect
          .poll(async () =>
            [...(await filesUnder(env.conversationsDir, env.conversationsDir))]
              .filter(([path, text]) => path.endsWith("/Tides.txt") || text.includes("opens at"))
              .map(([path]) => path),
          )
          .toEqual([]);
      } finally {
        await env.core.close();
      }
    },
  );
});

describe("two changed Documents of one name, one taken away while the Check lays them out (#4392)", () => {
  // protects=when one sentence cites two changed Documents that share a name and one is unshared as the report's layout writes, the report still names the other's file to read again (#4392); fails_when=the Documents are told apart by name, so the one still shared is dropped with the one that went and its file is never named
  it("names the file of the one still shared", async () => {
    const first = await createSourceFolder();
    const second = await createSourceFolder();
    const goingPath = await writeSourceFile(first, "Tides.md", FIRST);
    const stayingPath = await writeSourceFile(
      second,
      "Tides.md",
      `${TIDES}\n\nThe pier is long.\n`,
    );
    const ids = { going: "", staying: "" };
    let core: Core | null = null;
    const seen = { going: "", staying: "", next: "" };
    const env = await setup(async (agent, request, folder) => {
      if (!core) throw new Error("No core");
      const ready = core;
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const index = await readFile(join(folder, CONVERSATION_INDEX_REL), "utf8");
      for (const [, path = ""] of index.matchAll(/^- (library\/[^|]*Tides[^|]*\.txt) \|/gm)) {
        const text = await readFile(join(folder, path.trim()), "utf8");
        if (text.includes("opens at dawn")) seen.going = path.trim();
        else seen.staying = path.trim();
      }
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const target = task.sentences[0];
      if (!target) throw new Error("No sentence");
      await editDocument(ready, goingPath, ids.going, EDITED);
      await editDocument(ready, stayingPath, ids.staying, `${TIDES}\n\nThe pier is now short.\n`);
      env.during.moment = "as the write starts";
      env.during.change = () => ready.assignDocumentGroup(ids.going, null);
      const moved = structured<Reported>(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: task.task,
            results: [
              {
                n: target.n,
                verdict: "supported",
                cites: [
                  { file: seen.going, quote: TIDES },
                  { file: seen.staying, quote: TIDES },
                ],
              },
            ],
          },
        }),
      );
      seen.next = moved.next ?? "";
      return { kind: "finished", reply: "Checked." };
    }, true);
    core = env.core;
    try {
      const [going, staying] = await addAndProcess(env.core, [goingPath, stayingPath]);
      if (!going || !staying || !env.folderId) throw new Error("No Documents");
      ids.going = going.id;
      ids.staying = staying.id;
      for (const id of [going.id, staying.id]) await env.core.assignDocumentGroup(id, env.folderId);
      const mind = await env.core.createMind({ title: "Harbour", folderId: env.folderId });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note(TIDES)]);
      await client.settled();
      client.doc.destroy();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairingId,
        words: "Check the Note.",
      });
      expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");

      expect(seen.going).not.toBe("");
      expect(seen.staying).not.toBe("");
      expect(seen.next).toContain(seen.staying);
      expect(seen.next).not.toContain(seen.going);
      expect(seen.next).toContain("No longer shared with you: “Tides”.");
    } finally {
      await env.core.close();
    }
  });
});

describe("a changed Document among 2,000, on the conversation-files path (#4392)", () => {
  // protects=a Document edited between the read and the Check, in a Library of 2,000, is laid out again alone: the Check reads and writes that one file (and the index), never the other 2,000 (#4392); fails_when=laying the changed Document out again reads or writes the whole Library's files
  it("lays out only the changed Document again", async () => {
    const source = await createSourceFolder();
    const sourcePath = await writeSourceFile(source, "Tides.md", FIRST);
    let documentId = "";
    let core: Core | null = null;
    const seen: { written: string[]; reads: number; reports: Reported[]; files: number } = {
      written: [],
      reads: -1,
      reports: [],
      files: 0,
    };
    const env = await setup(async (agent, request, folder) => {
      const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
      const laidOut = await snapshotFiles(folder);
      const path = [...laidOut.files.keys()].find((each) => each.endsWith("/Tides.txt")) ?? "";
      await readFile(join(folder, path), "utf8");
      const task = structured<{ task: string; sentences: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const target = task.sentences[0];
      if (!target || !core) throw new Error("No sentence");
      await editDocument(core, sourcePath, documentId, EDITED);
      const before: FileSnapshot = await snapshotFiles(folder);
      seen.files = before.files.size;
      env.reads.count = 0;
      const report = async (taskId: string) =>
        structured<Reported>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: taskId,
              results: [
                { n: target.n, verdict: "supported", cites: [{ file: path, quote: TIDES }] },
              ],
            },
          }),
        );
      const moved = await report(task.task);
      seen.reads = env.reads.count;
      seen.written = filesWritten(before, await snapshotFiles(folder));
      seen.reports.push(moved, await report(moved.task ?? task.task));
      return { kind: "finished", reply: "Checked." };
    });
    core = env.core;
    try {
      await buildSyntheticLibrary(
        env.core,
        env.dataDir,
        await createTempDataFolder(),
        2000,
        40,
        Array.from({ length: 2000 }, () => 2_000),
      );
      const [doc] = await addAndProcess(env.core, [sourcePath]);
      if (!doc) throw new Error("No Document");
      documentId = doc.id;
      const mind = await env.core.createMind({ title: "Tides" });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note("Spring tides happen twice a month.")]);
      await client.settled();
      client.doc.destroy();
      const start = await env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairingId,
        words: "Check the Note.",
      });
      expect((await turnEnded(env.core, start, env.events)).state).toBe("landed");
      expect(seen.files).toBeGreaterThan(2000);
      expect(seen.reads).toBe(1);
      expect(seen.written.map((each) => each.split("/").at(-1)).sort()).toEqual([
        ".incarnamind-library-manifest.json",
        "INDEX.txt",
        "INDEX.txt",
        "Tides.txt",
      ]);
      expect(seen.reports.map((each) => each.marked)).toEqual([0, 1]);
      expect(seen.reports[1]?.unconfirmed).toEqual([]);
    } finally {
      await env.core.close();
    }
  }, 120_000);
});
