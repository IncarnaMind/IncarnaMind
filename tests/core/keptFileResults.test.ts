/**
 * What a checked workbook or deck keeps of its results when a new version of it is read (#4972):
 * the result of every line that reads as it did, with what it was checked with, and no other. The
 * User's AI is then asked about the rest alone.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import {
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { type SheetBuilder, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type PlainSlide, plainDeck } from "../helpers/pptx";

const SOURCE = "Kestrel 100. Heron 200. Dunlin 300. The harbour has 14 berths.";

/** What the User's AI says of a line: supported when `SOURCE` holds its figure, else not. */
const figureOf = (text: string) => /\d[\d,]*/u.exec(text.split("—").at(-1) ?? "")?.[0] ?? "";

let core: Core;
let folder: string;
/** The lines the User's AI was asked about in the last check. */
let asked: string[];
let targetId = "";

const ownAi: OwnAiRunner = {
  installed: async () => true,
  purge: async () => true,
  choosesModes: () => true,
  status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
  run: async (request) => {
    request.started?.();
    const agent = await connectLegacyAgent(request.server);
    try {
      const given = structured<{ task: string; sentences?: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
      );
      const sentences = given.sentences ?? [];
      asked.push(...sentences.map(({ text }) => text));
      if (sentences.length === 0) return { kind: "finished", reply: "Done." };
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: SOURCE } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote: SOURCE })) },
        }),
      );
      const cite = citations.find((each) => each.cite !== null)?.cite;
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: targetId,
          task: given.task,
          results: sentences.map(({ n, text }) =>
            SOURCE.includes(figureOf(text))
              ? { n, verdict: "supported", cites: [cite] }
              : { n, verdict: "unsupported" },
          ),
        },
      });
      return { kind: "finished", reply: "Done." };
    } finally {
      await agent.close();
    }
  },
};

const fileNamed = async (name: string) => {
  const found = (await core.listDocuments()).find((each) => each.path === join(folder, name));
  if (!found) throw new Error(`No ${name}.`);
  return found;
};

/** The file's results as they show: each line's words with its state. */
async function resultsOf(name: string): Promise<string[]> {
  const { id } = await fileNamed(name);
  const { blocks } = await connectToFileCheck(core, id);
  return markedSentences(blocks).map(({ check }) => `${check.text}: ${check.state}`);
}

/** Saves the file again, as its program does, and waits for what it keeps. */
async function save(name: string, contents: Buffer): Promise<void> {
  const before = await fileNamed(name);
  const kept = new Promise<void>((resolve) => {
    const off = core.on("checkDoc.changed", ({ of }) => {
      if (of.kind !== "file" || of.documentId !== before.id) return;
      off();
      resolve();
    });
  });
  await writeFile(join(folder, name), contents);
  await core.reconcileDocuments();
  await waitForProcessing(core, [before.id]);
  expect((await fileNamed(name)).contentHash).not.toBe(before.contentHash);
  // The file is open: its tab reads the check of the new version, which has none yet.
  await core.readCheckDoc({ kind: "file", documentId: before.id });
  await kept;
}

async function check(name: string): Promise<string[]> {
  asked = [];
  const { id: documentId } = await fileNamed(name);
  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", () => {
      off();
      resolve();
    });
  });
  const started = await core.checkItem({ item: { kind: "file", documentId } });
  if (started.kind !== "own-ai") throw new Error(`Not checked: ${JSON.stringify(started)}`);
  targetId = started.targetId;
  await ended;
  return [...new Set(asked)];
}

async function begin(name: string, contents: Buffer): Promise<void> {
  await writeSourceFile(folder, "Survey.md", SOURCE);
  await writeSourceFile(folder, name, contents);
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
  await check(name);
}

describe("results a checked file keeps (#4972)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  beforeEach(async () => {
    ({ core } = await startAgentsCore(checkingModel({}), { ownAi }, { modelSetUp: false }));
    folder = await createSourceFolder();
  });

  const book = (fill: (sheet: SheetBuilder) => void, name = "Plan"): Buffer => {
    const made = new WorkbookBuilder();
    const sheet = made.sheet(name).text("A1", "Ferry").text("B1", "Trips");
    fill(sheet);
    return made.xlsx();
  };
  const plan = (sheet: SheetBuilder) =>
    sheet
      .text("A2", "Kestrel")
      .number("B2", 100)
      .text("A3", "Heron")
      .number("B3", 200)
      .text("A4", "Dunlin")
      .number("B4", 999);

  test("probe", async () => {
    await begin("Plan.xlsx", book(plan));
    const { appendFile } = await import("node:fs/promises");
    const say = (...x: unknown[]) => appendFile(".rv/probe.txt", `${JSON.stringify(x, null, 1)}\n`);
    await say(asked, await resultsOf("Plan.xlsx"));
    await save("Plan.xlsx", book((s) => plan(s).number("B3", 250)));
    await say(await resultsOf("Plan.xlsx"), await check("Plan.xlsx"), await resultsOf("Plan.xlsx"));
  }, 60_000);
});
