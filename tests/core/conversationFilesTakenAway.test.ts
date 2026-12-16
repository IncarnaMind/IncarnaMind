/**
 * Text the User takes away while a Note's conversation runs (#4392): a deleted Document's copy goes
 * from the folder and the index within the settle time without stopping the request, and a quote by
 * its path answers as a removed Document. A changed Document's copy keeps its old text until the
 * next request, and a quote from that old text is refused as changed, never confirmed.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ALL_SHARED_ID, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close?(): Promise<void>;
}

interface Report {
  readonly unconfirmed?: number[];
}

const OLD = "The harbour board met on 4 March.";
const NEW = "The harbour board met on 9 April.";

const answer = (result: unknown): { structured: Report; text: string } => {
  const { structuredContent, content } = result as {
    structuredContent?: Report;
    content?: { text?: string }[];
  };
  return {
    structured: structuredContent ?? {},
    text: content?.map((c) => c.text).join("\n") ?? "",
  };
};

async function setUp(
  act: (ctx: { agent: Agent; folder: string; mindId: string; core: Core }) => Promise<void>,
) {
  await buildAgentShim();
  const base = await createTempDataFolder();
  const conversationsDir = join(base, "conversations");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  let core: Core | undefined;
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request) {
      request.started?.();
      const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
      try {
        const folder = await folderFor(request.conversation?.key ?? "none");
        const mindId = request.prompt.match(/mindId: ([^)\s]+)\)/)?.[1] ?? "";
        if (core) await act({ agent, folder, mindId, core });
        return { kind: "finished", reply: "Checked." };
      } finally {
        await agent.close?.().catch(() => undefined);
      }
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile: join(base, "conversation-files-dirs.json"),
  });
  const started = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  core = started.core;
  core.on("consent.requested", (req) => void core?.respondToConsent(req.requestId, true));
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Taken away",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  const src = await createSourceFolder();
  const path = await writeSourceFile(src, "Minutes.md", `# Minutes\n\n${OLD}\n`);
  const kept = await writeSourceFile(
    src,
    "Agenda.md",
    "# Agenda\n\nThe ferry timetable is next.\n",
  );
  const [doc] = await addAndProcess(core, [path, kept]);
  if (!doc) throw new Error("Could not add the Document");
  const mind = await core.createMind({ title: "Board" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(OLD)]);
  await client.settled();
  client.doc.destroy();
  return { core, pairingId: pairing.id, mindId: mind.id, doc, path };
}

function ended(core: Core, turnId: string): Promise<NoteTurnEvent> {
  return new Promise((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (event.turnId !== turnId) return;
      if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
        off();
        resolve(event);
      }
    });
  });
}

async function quoteFrom(
  agent: Agent,
  mindId: string,
  file: string,
): Promise<Report & { text: string }> {
  const task = answer(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }))
    .structured as unknown as { task: string; sentences: { n: number }[] };
  const reply = answer(
    await agent.callTool({
      name: "report_check",
      arguments: {
        mindId,
        task: task.task,
        results: task.sentences.map((sentence) => ({
          n: sentence.n,
          verdict: "supported",
          cites: [{ file, quote: OLD }],
        })),
      },
    }),
  );
  return { ...reply.structured, text: reply.text };
}

/** The copy of the Minutes Document, by its path from the conversation's folder, or null. */
const copyIn = async (folder: string): Promise<string | null> => {
  const names = await readdir(join(folder, "library"), { recursive: true }).catch(() => []);
  const found = names.find((name) => /(^|[\\/])Minutes[^/\\]*\.txt$/.test(name));
  return found ? `library/${found.split(sep).join("/")}` : null;
};

describe("text taken away while a Note's conversation runs (#4392)", () => {
  it("removes a deleted Document's copy and index line at once, and a quote by its path answers as removed", async () => {
    const seen: { file: string | null; goneMs: number | null; index: string } = {
      file: null,
      goneMs: null,
      index: "",
    };
    const { core, pairingId, mindId, doc } = await setUp(async ({ agent, folder, core }) => {
      seen.file = await copyIn(folder);
      if (!seen.file) return;
      const deletedAt = Date.now();
      await core.deleteDocument(doc.id);
      const index = () => readFile(join(folder, "library", "INDEX.txt"), "utf8").catch(() => "");
      const taken = async () => !(await copyIn(folder)) && !(await index()).includes("Minutes");
      while (!(await taken()) && Date.now() - deletedAt < 5_000) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      seen.goneMs = (await taken()) ? Date.now() - deletedAt : null;
      seen.index = await index();
      await quoteFrom(agent, mindId, seen.file);
    });
    const start = await core.askInNote({ mindId, pairingId, words: "Check it." });
    if (start.kind !== "started") throw new Error(`Request not started: ${start.kind}`);
    const end = await ended(core, start.turnId);

    expect(seen.file).not.toBeNull();
    expect(seen.goneMs).not.toBeNull();
    expect(seen.goneMs ?? Number.POSITIVE_INFINITY).toBeLessThan(2_000);
    expect(seen.index).not.toContain("Minutes");
    expect(seen.index).toContain("Agenda");
    const client = await connectToMind(core, mindId);
    const marks = claimSpans(readMind(client), null);
    client.doc.destroy();
    expect(marks.map((mark) => [mark.check?.state, mark.check?.reason])).toEqual([
      ["not-checked", "document-removed"],
    ]);
    expect(end.state).toBe("landed");
  }, 60_000);

  it("keeps a changed Document's old copy until the next request, and refuses a quote from it as changed", async () => {
    const seen = { before: "", after: "", reply: "" };
    const { core, pairingId, mindId, doc, path } = await setUp(async ({ agent, folder, core }) => {
      const file = (await copyIn(folder)) ?? "";
      seen.before = await readFile(join(folder, file), "utf8");
      await writeFile(path, `# Minutes\n\n${NEW}\n`);
      await core.reconcileDocuments();
      await waitForDocuments(core, (all) => {
        const now = all.find((d) => d.id === doc.id);
        if (!now || now.contentHash === doc.contentHash || now.status !== "ready") {
          throw new Error("change not read yet");
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      seen.after = await readFile(join(folder, file), "utf8");
      seen.reply = (await quoteFrom(agent, mindId, file)).text;
    });
    const start = await core.askInNote({ mindId, pairingId, words: "Check it." });
    if (start.kind !== "started") throw new Error(`Request not started: ${start.kind}`);
    await ended(core, start.turnId);

    expect(seen.before).toContain(OLD);
    expect(seen.after).toContain(OLD);
    expect(seen.reply).toContain("changed since it was read");
    const client = await connectToMind(core, mindId);
    const marks = claimSpans(readMind(client), null);
    client.doc.destroy();
    expect(marks.filter((mark) => mark.check?.state === "supported")).toEqual([]);
  }, 60_000);
});
