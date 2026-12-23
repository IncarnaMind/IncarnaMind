/**
 * A Linked folder with a report and the Documents it is checked against, saved over, added to and
 * taken from as the User's own files are, and Claude Code reading each line off the Passages it is
 * given with it, as a careful reader would.
 */
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import type { CheckItem, Document, OwnAiCheckEnd } from "../../src/core/api";
import { restsOn } from "../../src/shared/claimChecks";
import { startAgentsCore } from "./agents";
import { countsOf, resultsIn } from "./checkedFiles";
import { checkingModel } from "./checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "./documents";
import { connectToFileCheck } from "./fileChecks";
import { type Agent, called, mindIdOf, type RunRequest, runner } from "./ownRunShared";
import { paragraph, wordFile } from "./word";

const NUMBER = /\d+/gu;
const HANDLED = /(\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\])([^[]*)/gu;
const shape = (text: string) => text.replace(NUMBER, "#").trim();
const numbers = (text: string) => text.match(NUMBER)?.join(" ") ?? "";

/** Supported where a given Passage says the line, contradicted where one gives another number. */
export const reading =
  (asked: string[], before?: () => unknown) => async (agent: Agent, request: RunRequest) => {
    await before?.();
    const mindId = mindIdOf(request);
    let { given } = await called(agent, "check_mind_yourself", { mindId });
    while (given.task && (given.sentences ?? []).length > 0) {
      const sentences = given.sentences ?? [];
      asked.push(...sentences.map(({ text }) => text));
      const said = (given.passages ?? []).flatMap(({ text }) =>
        [...text.matchAll(HANDLED)].map(([, cite = "", words = ""]) => ({ cite, words })),
      );
      const reported = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: sentences.map(({ n, text }) => {
          const same = said.filter(({ words }) => shape(words) === shape(text));
          const agree = same.filter(({ words }) => numbers(words) === numbers(text));
          const otherwise = same.filter((each) => !agree.includes(each)).map(({ cite }) => cite);
          const cites = agree.map(({ cite }) => cite).slice(0, 1);
          if (same.length === 0)
            return { n, verdict: "not found", cites: [], explanation: "No Document says it." };
          return otherwise.length === 0
            ? { n, verdict: "supported", cites }
            : {
                n,
                verdict: "contradicted",
                cites: [...cites, ...otherwise.slice(0, 1)],
                otherwise: otherwise.slice(0, 1),
                explanation: "A Document gives another number.",
              };
        }),
      });
      if (reported.refused) throw new Error(reported.text);
      given = reported.given;
    }
    return { kind: "finished", reply: "" } as const;
  };

/** A Word file of `lines`, a paragraph each. */
export const wordOf = (lines: readonly string[], footer?: string) =>
  wordFile({
    body: lines.map((line) => paragraph(line)).join(""),
    ...(footer && {
      footers: { rIdF1: paragraph(footer) },
      sectPr: '<w:footerReference w:type="default" r:id="rIdF1"/>',
    }),
  });

/** The Linked folder holding `files` by name, with Claude Code connected to it, held by `before` as each run begins. */
export async function changingSources(
  files: Readonly<Record<string, string | Buffer>>,
  before?: () => unknown,
) {
  const asked: string[] = [];
  const own = runner(reading(asked, before));
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const directory = await createSourceFolder();
  const pathOf = (name: string) => join(directory, name);
  const read = async () => {
    await core.reconcileDocuments();
    const documents = await core.listDocuments();
    await waitForProcessing(
      core,
      documents.filter((each) => each.fileStatus === "available").map(({ id }) => id),
    );
  };
  const save = async (name: string, content: string | Buffer) => {
    await writeSourceFile(directory, name, content);
    await read();
  };
  for (const [name, content] of Object.entries(files))
    await writeSourceFile(directory, name, content);
  const { bound } = await core.addLinkedFolder(directory);
  const folderId = bound?.folder.id;
  if (!folderId) throw new Error("The folder wasn't linked.");
  await read();
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folderId],
    propose: false,
  });
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));

  const document = async (name: string): Promise<Document> => {
    const found = (await core.listDocuments()).find(({ path }) => path === pathOf(name));
    if (!found) throw new Error(`No ${name}.`);
    return found;
  };
  /** Presses Check on an item and waits for its end: the lines the AI was asked about. */
  const press = async (
    item: CheckItem,
    options: { again?: boolean; added?: boolean } = {},
  ): Promise<string[]> => {
    asked.length = 0;
    const before = ends.length;
    const start = await core.checkItem({ item, ...options });
    if (start.kind !== "own-ai" || start.start.kind !== "started")
      throw new Error(JSON.stringify(start));
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(before);
    return [...asked];
  };
  const file = async (name: string) =>
    ({ kind: "file", documentId: (await document(name)).id }) as const;
  /** A checked file's row in All, its results, and what its card counts. */
  const shown = async (name: string) => {
    const item = await file(name);
    const [row] = await core.checkStates([item]);
    const client = await connectToFileCheck(core, item.documentId);
    const results = resultsIn(client);
    return {
      row,
      results: Object.fromEntries(results.map(({ sentence, check }) => [sentence, check.state])),
      textOf: (checkId: string) =>
        results.find(({ check }) => check.id === checkId)?.sentence ?? checkId,
      restsOn: (text: string) =>
        results
          .filter(({ sentence }) => sentence === text)
          .flatMap(({ check }) => restsOn(check).map(({ documentId }) => documentId)),
      ...(await countsOf(core, client, client.targetId, folderId)),
    };
  };
  return {
    core,
    folderId,
    asked,
    ends,
    runs: own.runs,
    pathOf,
    read,
    save,
    document,
    press,
    file,
    shown,
    move: async (from: string, to: string) => {
      await rename(pathOf(from), to);
      await read();
    },
    remove: async (name: string) => {
      await rm(pathOf(name));
      await read();
    },
  };
}
