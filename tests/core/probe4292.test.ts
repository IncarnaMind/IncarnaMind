import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  NOT_IN_A_FOLDER_ID,
  type OwnAiCheckEnd,
  type SearchScope,
} from "../../src/core/api";
import { setMindScope } from "../../src/shared/mindScope";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
const CLAIM = "The beacon flashes every six seconds at the north pier.";
const out = (line: unknown) => {
  const file = process.env.PROBE_OUT;
  if (file) appendFileSync(file, `${JSON.stringify(line)}\n`);
};

interface Case {
  name: string;
  reach: "harbor" | "unfiled" | "empty" | "all";
  folder: "none" | "harbor";
  scope: (ids: Ids) => SearchScope | null;
  before?: (env: Env) => Promise<void>;
}
interface Ids {
  docA: string;
  docB: string;
  docC: string;
  blank: string;
  harbor: string;
  desert: string;
  tag: string;
}
type Env = Awaited<ReturnType<typeof setup>>;

async function setup(told: string[]) {
  const dataDir = await createTempDataFolder();
  const sources = await createSourceFolder();
  const shim = await buildAgentShim();
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request: RunRequest) => {
      request.started?.();
      const agent = await connectLegacyAgent(request.server);
      try {
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        const res = (await agent.callTool({
          name: "check_mind_yourself",
          arguments: { mindId },
        })) as { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown };
        told.push(
          `${res.isError ? "ERROR " : ""}${(res.content ?? []).map((c) => c.text ?? "").join(" | ")}`,
        );
      } finally {
        await agent.close();
      }
      return { kind: "finished", reply: "" };
    },
    purge: async () => true,
  };
  const core = startCore(dataDir, {
    ownAi: adapter,
    agents: { ...(await agentsAdapter(dataDir)), shimScript: shim },
  });
  const harbor = await core.createLibraryGroup({ name: "Harbor", description: "" });
  const desert = await core.createLibraryGroup({ name: "Desert", description: "" });
  const empty = await core.createLibraryGroup({ name: "Empty", description: "" });
  const [docA, docB, docC, blank] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbor-A.md", `# Harbor A\n\n${CLAIM}\n`),
    await writeSourceFile(sources, "Harbor-B.md", "# Harbor B\n\nThe lantern runs on solar.\n"),
    await writeSourceFile(sources, "Desert-C.md", "# Desert C\n\nThe tower flashes red.\n"),
    await writeSourceFile(sources, "Blank.md", "   \n"),
  ]);
  if (!docA || !docB || !docC || !blank) throw new Error("Documents were not added.");
  await core.assignDocumentGroup(docA.id, harbor.id);
  await core.assignDocumentGroup(docB.id, harbor.id);
  await core.assignDocumentGroup(docC.id, desert.id);
  await core.assignDocumentGroup(blank.id, harbor.id);
  const tag = await core.createTag({ name: "Beacons" });
  await core.setOwnAiProgram("claude-code", true);
  const pairing = (await core.getAgents()).pairings.find((each) => each.client === "claude-code");
  if (!pairing) throw new Error("no pairing");
  return {
    core,
    pairing,
    harbor,
    desert,
    empty,
    ids: {
      docA: docA.id,
      docB: docB.id,
      docC: docC.id,
      blank: blank.id,
      harbor: harbor.id,
      desert: desert.id,
      tag: tag.id,
    },
    blankDoc: blank,
  };
}

const none = () => null;
const cases: Case[] = [
  { name: "B1 unfiled, no scope, AI given Harbor", reach: "harbor", folder: "none", scope: none },
  {
    name: "B1 unfiled, no scope, AI given only Not in a Folder, no unfiled Documents",
    reach: "unfiled",
    folder: "none",
    scope: none,
  },
  {
    name: "B1 unfiled, no scope, AI given only an empty Folder",
    reach: "empty",
    folder: "none",
    scope: none,
  },
  { name: "B1 unfiled, no scope, AI given everything", reach: "all", folder: "none", scope: none },
  {
    name: "B2 chosen B deleted, A kept",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [], documentIds: [ids.docA, ids.docB] }),
    before: async (env) => env.core.deleteDocument(env.ids.docB),
  },
  {
    name: "B2 chosen C behind a wall, A kept",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [], documentIds: [ids.docA, ids.docC] }),
    before: async (env) => {
      await env.core.updateLibraryGroup(env.desert.id, {
        name: "Desert",
        description: "",
        keepInside: true,
      });
    },
  },
  {
    name: "B2 only chosen Document deleted",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [], documentIds: [ids.docB] }),
    before: async (env) => env.core.deleteDocument(env.ids.docB),
  },
  {
    name: "C2.2 chosen Folder deleted",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [ids.desert], tagIds: [], documentIds: [ids.docA] }),
    before: async (env) => {
      await env.core.deleteLibraryGroup(env.desert.id);
    },
  },
  {
    name: "C2.2 chosen Tag deleted",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [ids.tag], documentIds: [ids.docA] }),
    before: async (env) => env.core.deleteTag(env.ids.tag),
  },
  {
    name: "C2.2 chosen blank Document beside A",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [], documentIds: [ids.docA, ids.blank] }),
  },
  {
    name: "C2.2 Note inside a wall, scope outside it",
    reach: "all",
    folder: "harbor",
    scope: (ids) => ({ folderIds: [], tagIds: [], documentIds: [ids.docC] }),
    before: async (env) => {
      await env.core.updateLibraryGroup(env.harbor.id, {
        name: "Harbor",
        description: "",
        keepInside: true,
      });
    },
  },
];

describe("probe #4292 on main", () => {
  it.each(cases)("$name", async (each) => {
    const told: string[] = [];
    const env = await setup(told);
    try {
      const reach =
        each.reach === "all"
          ? [ALL_SHARED_ID]
          : each.reach === "harbor"
            ? [env.harbor.id]
            : each.reach === "empty"
              ? [env.empty.id]
              : [NOT_IN_A_FOLDER_ID];
      await env.core.updateAgent(env.pairing.id, { folderIds: reach });
      const mind = await env.core.createMind({
        title: each.name,
        ...(each.folder === "harbor" && { folderId: env.harbor.id }),
      });
      const client = await connectToMind(env.core, mind.id);
      writeMind(client, [note(CLAIM)]);
      setMindScope(client.doc, each.scope(env.ids));
      await client.settled();
      await each.before?.(env);
      const ended: OwnAiCheckEnd[] = [];
      env.core.on("agents.ownCheck", (end) => ended.push(end));
      const start = await env.core.checkWithOwnAi(mind.id);
      if (start.kind === "started") {
        const deadline = Date.now() + 15_000;
        while (ended.length === 0 && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      const windowCheck = await env.core
        .checkMind({
          requestId: crypto.randomUUID(),
          mindId: mind.id,
          mode: "all",
          allDocuments: false,
        })
        .then(
          (r) => r.kind,
          (e: unknown) => `threw ${String(e)}`,
        );
      out({
        case: each.name,
        start: start.kind === "started" ? "started" : start,
        end: ended.map((e) => ({ outcome: e.outcome, problem: e.problem })),
        aiTold: told,
        windowCheck,
      });
      expect(true).toBe(true);
    } finally {
      await env.core.close();
    }
  });
});
