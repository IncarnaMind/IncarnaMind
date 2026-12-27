import type { JSONContent } from "@tiptap/core";
import { expect } from "vitest";
import type { AnalysisRuntime } from "../../src/core/adapters";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "./documents";
import { connectToMind } from "./mindClient";
import { note, readMind, writeMind } from "./minds";
import { type Agent, called, type Given, mindIdOf, runner } from "./ownRunShared";

export type Judge = (agent: Agent, given: Given) => Promise<Record<string, unknown>[]>;

/** One sentence checked on the User's own AI against `files`; `judge` answers each page and may read first. */
export async function checkOnOwnAi(
  sentence: string | JSONContent | readonly JSONContent[],
  judge: Judge,
  files: Record<string, string | Uint8Array>,
  /** How many pages each run answers before it stops. */
  pagesARun = 10,
  analysisRuntime?: AnalysisRuntime,
) {
  const pages: Given[] = [];
  const how: string[] = [];
  const { adapter: ownAi } = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let given: Given = (await called(agent, "check_mind_yourself", { mindId })).given;
    for (let at = 0; at < pagesARun && given.task && given.sentences?.length; at += 1) {
      pages.push(given);
      how.push([(given as { how?: string }).how, (given as { more?: string }).more].join("\n"));
      const results = await judge(agent, given);
      const reported = await called(agent, "report_check", { mindId, task: given.task, results });
      // What it couldn't take is reported again with the same task.
      given = reported.given.unreported?.length
        ? { ...given, next: reported.given.next }
        : reported.given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi, ...(analysisRuntime && { analysisRuntime }) },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const paths: string[] = [];
  for (const [name, words] of Object.entries(files))
    paths.push(await writeSourceFile(sources, name, words));
  const added = await addAndProcess(core, paths);
  const folder = await core.createLibraryGroup({ name: "Rollout", description: "" });
  for (const { id } of added) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const mind = await core.createMind({ title: "Rollout notes", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    typeof sentence === "string"
      ? [note(sentence)]
      : Array.isArray(sentence)
        ? [...sentence]
        : [sentence as JSONContent],
  );
  await client.settled();
  const ends: unknown[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  expect(await core.checkWithOwnAi(mind.id)).toMatchObject({ kind: "started" });
  await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
  await client.settled();
  const claims = claimSpans(readMind(client), null);
  return {
    core,
    mindId: mind.id,
    pages,
    how,
    claims,
    note: readMind(client),
    skipped: mindCheckOf(client.doc)?.skipped ?? [],
    folderId: folder.id,
    states: claims.map(({ check }) => check.state),
  };
}
