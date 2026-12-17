/**
 * A file with no Document to check it against says so before anything is asked (#4244): its Folder
 * holds nothing else, or only copies of it, which a check leaves out. The User's own Claude Code is
 * never started, and the card says what to do in plain words, the words a Note's Check uses, with
 * no "note" in them. Through the core's public interface, the scripted runner standing in for the
 * User's own AI.
 */
import { beforeAll, describe, expect, test } from "vitest";
import type { OwnAiCheckProblem } from "../../src/core/api";
import { ownCheckProblemKey } from "../../src/renderer/src/components/agents/agentWords";
import { translate } from "../../src/shared/i18n";
import { messages } from "../../src/shared/i18n/en/agents/ownCheck";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { runner } from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

const STUDY =
  "The ferry carried 41,200 passengers in 2025.\n\nCrossings fell by a tenth in the winter storms.\n";
const LOG = "The harbour log notes 41,200 ferry passengers in 2025.\n";
const NOT_A_PDF = "This is not a PDF at all.";

/**
 * Checks "Ferry study.md" in a Folder that also holds `copies` copies of it, and the Harbour log
 * when `other` (outside that Folder when `outside`), on the User's own Claude Code with no model
 * set up; the Folder keeps its Documents inside when `walled`, and holds a PDF that can't be read
 * when `broken`.
 */
async function checkStudy({
  copies = 0,
  other = false,
  outside = false,
  walled = false,
  broken = false,
}) {
  const own = runner(async () => ({ kind: "finished", reply: "" }));
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  try {
    const sources = await createSourceFolder();
    const files = [
      await writeSourceFile(sources, "Ferry study.md", STUDY),
      ...(await Promise.all(
        Array.from({ length: copies }, (_, at) =>
          writeSourceFile(sources, `Ferry study (${at + 2}).md`, STUDY),
        ),
      )),
      ...(broken ? [await writeSourceFile(sources, "Survey.pdf", NOT_A_PDF)] : []),
      ...(other ? [await writeSourceFile(sources, "Harbour log.md", LOG)] : []),
    ];
    const added = await addAndProcess(core, files);
    expect(added).toHaveLength(files.length);
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const filed = outside ? added.slice(0, -1) : added;
    for (const each of filed) await core.assignDocumentGroup(each.id, coast.id);
    if (walled) {
      await core.updateLibraryGroup(coast.id, {
        name: coast.name,
        description: coast.description,
        keepInside: true,
      });
    }
    await core.setAgentsEnabled(true);
    await core.connectAgent({ name: "Claude Code", client: "claude-code", folderIds: [coast.id] });
    const [study] = added;
    if (!study) throw new Error("The study wasn't added.");
    const start = await core.checkItem({ item: { kind: "file", documentId: study.id } });
    return { start, runs: () => own.runs.length, folderId: coast.id };
  } finally {
    core.close();
  }
}

describe("a file with nothing to check it against (#4244)", () => {
  // protects=a file whose Folder holds nothing else, or only its copies, is told so before a request is spent; fails_when=the User's own AI is started and ends "finished without marking this note"
  test.each([
    ["no other Document", 0],
    ["only copies of it", 2],
  ])("with %s, says there is nothing to check against and starts nothing", async (_, copies) => {
    const { start, runs } = await checkStudy({ copies });
    expect(start).toMatchObject({
      kind: "own-ai",
      start: { kind: "problem", problem: "no-documents" },
    });
    expect(runs()).toBe(0);
  });

  // protects=one real Document beside the copies is enough to check against; fails_when=the copies make the check refuse a file that has a Document to stand on
  test("with copies and one other Document, checks it", async () => {
    const { start } = await checkStudy({ copies: 1, other: true });
    expect(start).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
  });

  // protects=a file alone in a walled Folder is told that Folder holds nothing to check it against, so its card adds into that Folder rather than to the Library, where the next Check still wouldn't look; fails_when=the refusal names no Folder and the User adds Documents outside the wall, to be told the same again
  test("alone in a walled Folder, names that Folder", async () => {
    const { start, runs, folderId } = await checkStudy({
      other: true,
      outside: true,
      walled: true,
    });
    expect(start).toMatchObject({
      kind: "own-ai",
      start: { kind: "problem", problem: "no-documents", folderId },
    });
    expect(runs()).toBe(0);
  });

  // protects=a file's Check looks in its own Folder, which holds the file, so a Document outside it doesn't count and the refusal names that Folder too; fails_when=the refusal names no Folder and the User adds Documents to the Library, to be told the same again
  test("alone in an unwalled Folder with a Document outside it, names that Folder", async () => {
    const { start, runs, folderId } = await checkStudy({ other: true, outside: true });
    expect(start).toMatchObject({
      kind: "own-ai",
      start: { kind: "problem", problem: "no-documents", folderId },
    });
    expect(runs()).toBe(0);
  });

  // protects=a file whose Folder's other Document couldn't be read is told that, not to add Documents, so its card says so with Try again; fails_when=the refusal drops the reason and the card tells the User to add Documents they already added
  test("with only a Document that couldn't be read beside it, says it couldn't be read", async () => {
    const { start, runs, folderId } = await checkStudy({ broken: true });
    expect(start).toMatchObject({
      kind: "own-ai",
      start: { kind: "problem", problem: "no-documents", folderId, unsearchable: "unreadable" },
    });
    expect(runs()).toBe(0);
  });

  // protects=the card's words for it are the Note's Check's own, in English and Chinese, and never call a file a note; fails_when=the card says "note" or the problem has no words
  test("the card says what to do, in the Note's Check's words", () => {
    const key = ownCheckProblemKey("no-documents", "claude-code");
    expect(key).toBe("checks.problem.no-documents.all");
    expect(translate("en", key)).toBe("Nothing to check against: add Documents first.");
    expect(translate("zh-CN", key)).toBe("没有可核对的文档：请先添加文档。");
    expect(translate("en", key)).not.toMatch(/note/i);
  });

  // protects=no line of a file's card calls it a note, whatever stopped the User's own AI, in English and Chinese; fails_when=a file's card says "this note" or "这篇笔记"
  test("no line of a file's card calls it a note", () => {
    const problems = Object.keys(messages).flatMap(
      (key) => /^agents\.ownCheck\.problem\.([a-z-]+)$/.exec(key)?.[1] ?? [],
    ) as OwnAiCheckProblem[];
    expect(problems).toContain("no-marks");
    for (const client of ["claude-code", "codex", "opencode", "qwen-code"]) {
      for (const problem of [...problems, "no-documents" as const]) {
        const key = ownCheckProblemKey(problem, client, { item: true });
        expect(translate("en", key), key).not.toMatch(/\bnotes?\b/i);
        expect(translate("zh-CN", key), key).not.toMatch(/笔记/);
      }
    }
    expect(translate("en", "agents.asked.checking.item", { agent: "Claude Code" })).toBe(
      "Checking this in Claude Code.",
    );
    expect(translate("zh-CN", "agents.asked.checking.item")).not.toMatch(/笔记/);
  });
});
