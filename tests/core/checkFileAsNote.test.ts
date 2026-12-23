/**
 * A file whose User has only a program that checks Notes (#4343): its Check says whether the file
 * can be checked as a Note made from it, and that Note's Check never reads the file.
 */
import { readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import {
  checkEvery,
  FERRY,
  makeRunner,
  OFFICE,
  offerIn,
  setup,
  startedIn,
} from "../helpers/checkInConversation";
import { filesFolderOf } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder } from "../helpers/documents";
import { xlsxOf } from "../helpers/office";
import { called } from "../helpers/ownRunShared";
import { para, pptxOf, sp, txBody } from "../helpers/pptx";
import { paragraph, wordFile } from "../helpers/word";

const onlyAntigravity = { installed: (client: string) => client === "antigravity" };

async function withFiles(
  files: Record<string, Uint8Array | string>,
  act: Parameters<typeof makeRunner>[0] = checkEvery,
) {
  const run = makeRunner(act, onlyAntigravity);
  const base = await setup(run.adapter);
  const folder = await createSourceFolder();
  const paths = Object.keys(files).map((name) => join(folder, name));
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(folder, name), bytes);
  const documents = await addAndProcess(base.core, paths);
  for (const { id } of documents) await base.core.assignDocumentGroup(id, base.bay.id);
  const fileAt = (at: number) => {
    const document = documents[at];
    if (!document) throw new Error(`No file at ${at}.`);
    return { kind: "file", documentId: document.id } as const;
  };
  const offered = async (at: number) => {
    const start = await base.core.checkItem({ item: fileAt(at) });
    return start.kind === "ask" ? (start.conversationOnly?.asNote ?? false) : start.kind;
  };
  return { ...base, paths, fileAt, offered };
}

const REPORT = wordFile({ body: `${paragraph(FERRY)}${paragraph(OFFICE)}` });

describe("a file checked as a Note", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it("is offered for a Word file that can be read, and for no other kind", async () => {
    const { offered, paths } = await withFiles({
      "Report.docx": REPORT,
      "Trips.xlsx": xlsxOf([
        {
          name: "Trips",
          rows: [
            ["Quarter", "Trips"],
            ["Spring", 120],
          ],
        },
      ]),
      "Deck.pptx": pptxOf({ slides: [{ shapes: sp({ body: txBody(para(FERRY)) }) }] }),
      "Mail.txt": FERRY,
    });
    expect([await offered(0), await offered(1), await offered(2), await offered(3)]).toEqual([
      true,
      false,
      false,
      false,
    ]);
    await rm(paths[0] as string);
    expect(await offered(0)).toBe(false);
  }, 90_000);

  it("never rests on the file, and is one Note however often it is asked for", async () => {
    const said: string[] = [];
    const { core, bay, fileAt, offered, pressOn, statesOf, ends } = await withFiles(
      { "Report.docx": REPORT },
      async (agent, request) => {
        const offer = offerIn(request);
        const folder = filesFolderOf(request);
        const [first] = offer?.sentences ?? [];
        if (!offer || !folder || !first) throw new Error("The conversation was given no check.");
        const files = await readdir(join(folder, "library"), { recursive: true });
        const file = files.find((each) => each.includes("Report"));
        if (!file) throw new Error(`The file isn't laid out: ${files.join(", ")}`);
        const cites = [{ file: `library/${file.replaceAll("\\", "/")}`, quote: first.text }];
        const { text } = await called(agent, "report_check", {
          mindId: offer.mindId,
          task: offer.task,
          results: [{ n: first.n, verdict: "supported", cites }],
        });
        said.push(text);
        return checkEvery(agent, request);
      },
    );
    expect(await offered(0)).toBe(true);
    const first = await core.editFileAsNote(fileAt(0));
    if (first.kind !== "opened") throw new Error(`Not opened: ${first.kind}`);
    expect(first.mind.folderId).toBe(bay.id);
    startedIn(await pressOn(first.mind.id));
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBe(1);
    expect(said[0]).toMatch(/can’t support itself|so it is no source for a check/);
    expect(await statesOf(first.mind.id)).toEqual(["checked 2/2"]);

    expect(await core.editFileAsNote(fileAt(0))).toMatchObject({
      kind: "opened",
      mind: { id: first.mind.id },
    });
    expect(await statesOf(first.mind.id)).toEqual(["checked 2/2"]);
  }, 90_000);
});
