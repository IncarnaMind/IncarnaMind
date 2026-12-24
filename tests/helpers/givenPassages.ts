/** What a check of a file hands the User's AI with each sentence, the other files being beside it. */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { startAgentsCore } from "./agents";
import { checkingModel } from "./checks";
import { createSourceFolder, waitForProcessing } from "./documents";
import { called, mindIdOf, runner } from "./ownRunShared";

export type Given = { document: string; folder?: string; text: string };

export interface GivenPage {
  how: string;
  sentences: string[];
}

/** The Passages a check of `target` hands over with each sentence, `files` being a Linked folder. */
export async function givenFor(
  files: Readonly<Record<string, Buffer>>,
  target: string,
  onPage: (page: GivenPage) => void = () => undefined,
) {
  const given = new Map<string, Given[]>();
  const own = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    let page = (await called(agent, "check_mind_yourself", { mindId })).given;
    const passages = new Map<string, Given>();
    while (page.task && page.sentences?.length) {
      onPage({ how: page.how ?? "", sentences: page.sentences.map(({ text }) => text) });
      for (const { ref, ...passage } of page.passages ?? []) passages.set(ref, passage);
      for (const { text, row, passages: refs = [] } of page.sentences) {
        given.set(
          row ? `${row}: ${text}` : text,
          refs.flatMap((ref) => passages.get(ref) ?? []),
        );
      }
      const results = page.sentences.map(({ n }) => ({ n, verdict: "nothing to check" }));
      page = (await called(agent, "report_check", { mindId, task: page.task, results })).given;
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const root = await createSourceFolder();
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  const { bound } = await core.addLinkedFolder(root);
  await core.reconcileDocuments();
  const documents = await core.listDocuments();
  await waitForProcessing(
    core,
    documents.map(({ id }) => id),
  );
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: bound ? [bound.folder.id] : [],
    propose: false,
  });
  const ended = new Promise<OwnAiCheckEnd>((resolve) => core.on("agents.ownCheck", resolve));
  const checked = documents.find(({ path }) => path === join(root, target));
  const start = await core.checkItem({
    item: { kind: "file", documentId: checked?.id ?? "" },
  });
  expect(start.kind).toBe("own-ai");
  await ended;
  return given;
}
