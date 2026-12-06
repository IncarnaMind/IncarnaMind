/**
 * A Word file someone else wrote, checked (#110, #4170): one press reads its text into the check
 * kept with its version, finds its claims and checks them against the User's Documents, the file
 * and its copies never evidence.
 */
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { verificationOf } from "../../src/shared/verification";
import { shownPassages } from "../helpers/citations";
import { addAndProcess } from "../helpers/documents";
import { appResult, checkFile, type FileCheckClient } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import type { ModelCall } from "../helpers/models";
import {
  CONTRADICTED,
  DIFFERS,
  SUPPORTED,
  setUpWordVerify as setUp,
} from "../helpers/verifiedWord";
import { paragraph, wordFile } from "../helpers/word";

/** Each claim's sentence and its mark's state, as the file's tab shows it now. */
async function shownChecks(core: Core, client: FileCheckClient) {
  await client.settled();
  const versions = new Map((await core.listDocuments()).map((each) => [each.id, each.contentHash]));
  return claimSpans(readMind(client), null).map((span) => [
    span.sentence.text,
    claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId: null,
      scope: null,
    }).state,
  ]);
}

/** Adds the file to the Library and presses its Check. */
async function checked(core: Core, path: string) {
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error(`${path} wasn't added.`);
  const { start, client } = await checkFile(core, document.id);
  if (!client) throw new Error(`The file's check wasn't made: ${JSON.stringify(start)}`);
  return { documentId: document.id, result: appResult(start), client };
}

describe("Check a Word file someone else wrote", () => {
  test("its claims are found and checked, kept with the file, and no Note is made", async () => {
    const { core, report } = await setUp();
    const { result, client } = await checked(core, report);

    expect(result).toMatchObject({ kind: "checked" });
    const shown = await shownChecks(core, client);
    expect(shown).toEqual(
      expect.arrayContaining([
        [SUPPORTED, "supported"],
        [CONTRADICTED, "contradicted"],
        [DIFFERS, "unsupported"],
      ]),
    );
    expect(await core.listMinds()).toEqual([]);
  });

  test("a long file is whole in its check, so a claim at its end is found", async () => {
    const { core, report } = await setUp();
    const filler = Array.from({ length: 450 }, (_, at) => paragraph(`Line ${at + 1}.`));
    await writeFile(report, wordFile({ body: [...filler, paragraph(CONTRADICTED)].join("") }));
    const { client } = await checked(core, report);

    expect(verificationOf(client.doc)?.claims?.map((claim) => claim.text)).toContain(CONTRADICTED);
    expect(await shownChecks(core, client)).toContainEqual([CONTRADICTED, "contradicted"]);
  });

  test("the file, a copy elsewhere and a copy under another name are left out of its evidence; ordinary search still finds them", async () => {
    const calls: ModelCall[] = [];
    const { core, sources, report } = await setUp(calls);
    await mkdir(join(sources, "Received"), { recursive: true });
    const copies = [
      join(sources, "Received", "Harbour report.docx"),
      join(sources, "Harbour report (from Dana).docx"),
    ];
    for (const copy of copies) await copyFile(report, copy);
    const added = await addAndProcess(core, copies);
    const { documentId } = await checked(core, report);

    const searched = calls.flatMap((call) =>
      call.results
        .filter((result) => result.tool === "search_documents")
        .flatMap((result) => shownPassages(result.text).map((passage) => passage.document)),
    );
    expect(searched.length).toBeGreaterThan(0);
    expect(new Set(searched)).toEqual(new Set(["Tides"]));
    const ids = new Set([documentId, ...added.map((document) => document.id)]);
    const found = await core.searchPassages("When was the harbour wall raised?");
    expect(found.some((each) => ids.has(each.documentId))).toBe(true);
  });
});
