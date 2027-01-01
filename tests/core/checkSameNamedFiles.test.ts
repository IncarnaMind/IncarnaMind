/**
 * A check in a Library of files that share one name, such as each project's README: what tells
 * them apart, and the month each is for, is worked out once, not for each part of the check.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { Core } from "../../src/core";
import * as periodNames from "../../src/core/agents/periodNames";
import * as documentNames from "../../src/shared/documentNames";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { judging, runner } from "../helpers/ownRunShared";

const FILES = 40;
const line = (at: number) => `Project ${at + 1} logged ${at + 11} high tides in March.`;

async function checked(core: Core, mindId: string) {
  const ended = new Promise((resolve) => core.on("agents.ownCheck", resolve));
  await core.checkItem({ item: { kind: "note", mindId } });
  await ended;
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

// protects=a check stays quick however many files share a name; fails_when=each part of a check, or each Passage it shows, compares every file with all of its name again (36 s for 100 sentences among 3,000 files, 2 s before)
it("tells files of one name apart once, not for each part of the check", async () => {
  const log = { drawn: [] as string[][], bytes: [] };
  const own = runner(judging(log));
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const folder = await createSourceFolder();
  for (let at = 0; at < FILES; at++)
    await writeSourceFile(folder, `project ${at + 1}/README.md`, line(at));
  const { bound } = await core.addLinkedFolder(folder);
  await core.reconcileDocuments();
  await waitForProcessing(
    core,
    (await core.listDocuments()).map(({ id }) => id),
  );
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: bound ? [bound.folder.id] : [],
    propose: false,
  });
  const mind = await core.createMind({ title: "Tides", folderId: bound?.folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    Array.from({ length: FILES }, (_, at) => note(line(at))),
  );
  await client.settled();
  const periods = vi.spyOn(periodNames, "periodOfFile");
  const places = vi.spyOn(documentNames, "whereShown");

  await checked(core, mind.id);

  expect(log.drawn.length).toBeGreaterThan(2);
  expect(log.drawn.flat()).toHaveLength(FILES);
  expect(periods.mock.calls.length).toBeLessThan(FILES * 2);
  expect(places.mock.calls.length).toBeLessThan(FILES);
}, 60_000);
