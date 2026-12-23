import { expect } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { connectLegacyAgent, startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { note, writeMind } from "./minds";

interface CheckTaskPayload {
  sentences: { n: number; text: string; passages?: string[] }[];
  passages: { ref: string; document: string; documentId: string; text: string }[];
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

function makeInspectRunner(
  getMindId: () => string,
  onTask: (task: CheckTaskPayload) => void,
): OwnAiRunner {
  return {
    installed: async () => true,
    purge: async () => true,
    choosesModes: () => true,
    status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
    run: async (request) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        onTask(
          structured<CheckTaskPayload>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: getMindId() },
            }),
          ),
        );
        return { kind: "finished", reply: "Done." };
      } finally {
        await agent.close();
      }
    },
  };
}

/** What the User's own AI is given for each sentence of a Note checked against `docs`. */
export async function runOwnCheckPassages(
  docs: readonly { name: string; content: string | Uint8Array }[],
  sentences: readonly string[],
): Promise<{
  bySentence: { text: string; passages: { document: string; text: string }[] }[];
  dataDir: string;
  docIds: string[];
}> {
  let mindId = "";
  let seen: CheckTaskPayload | null = null;
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}, []),
    {
      ownAi: makeInspectRunner(
        () => mindId,
        (task) => {
          seen = task;
        },
      ),
    },
    { modelSetUp: false },
  );
  await core.setAgentsEnabled(true);
  const folder = await core.createLibraryGroup({ name: "Check Scope", description: "" });
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (const doc of docs) paths.push(await writeSourceFile(sources, doc.name, doc.content));
  const added = await addAndProcess(core, paths, 120_000);
  for (const doc of added) await core.assignDocumentGroup(doc.id, folder.id);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: false,
  });
  const mind = await core.createMind({ title: "Check Note", folderId: folder.id });
  mindId = mind.id;
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    sentences.map((s) => note(s)),
  );
  await client.settled();
  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", (event) => {
      if (event.mindId === mind.id) {
        off();
        resolve();
      }
    });
  });
  expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
  await ended;
  const payload = seen as CheckTaskPayload | null;
  const byRef = new Map((payload?.passages ?? []).map((p) => [p.ref, p]));
  const bySentence = sentences.map((text, index) => {
    const item = payload?.sentences[index];
    const passages = (item?.passages ?? []).flatMap((ref) => {
      const found = byRef.get(ref);
      return found ? [{ document: found.document, text: found.text }] : [];
    });
    return { text, passages };
  });
  return { bySentence, dataDir, docIds: added.map((d) => d.id) };
}
