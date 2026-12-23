/**
 * What an earlier version's check left on sentences it cut in the wrong place stays on its words
 * after an update (#5013): nothing is asked again, the core and the editor count alike, and a
 * sentence is cut and asked as one once the User edits it.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import {
  everySentence,
  markedSentences,
  markSentence,
  updateChecks,
} from "../../src/core/answers/checks/sentences";
import { judgedWithOf } from "../../src/core/answers/checks/standing";
import { type CheckItem, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { textBlocks } from "../../src/core/proposals/write";
import { openDatabase } from "../../src/core/storage";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { isCheckKey } from "../../src/shared/markKeys";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../src/shared/mindCheck";
import { earlierSentenceSpans } from "../../src/shared/sentences";
import { verificationOf } from "../../src/shared/verification";
import { buildAgentShim } from "../helpers/agents";
import {
  checkedFilesCore,
  checkingCore,
  countsOf,
  resultsIn,
  type Verdict,
} from "../helpers/checkedFiles";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck, type FileCheckClient } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { paragraph, run, wordFile } from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const PARAGRAPHS = {
  en: {
    fact: "The harbour has two owners.",
    lines: [
      "The harbour opened in May. A. Smith and B. Jones own 40% of it each.",
      "The U.S. Government paid for the second pier in full. It is open all year.",
      "J. K. Rowling opened the north pier in June.",
    ],
    left: "J. K. Rowling opened the north pier in June.",
    pieces: [
      "The harbour opened in May.",
      "A.",
      "Smith and B.",
      "Jones own 40% of it each.",
      "The U.S.",
      "Government paid for the second pier in full.",
      "It is open all year.",
    ],
    noClaim: ["A.", "The U.S."],
    edit: "Jones",
    whole: "A. Smith and B. Harper Jones own 40% of it each.",
  },
  "zh-CN": {
    fact: "港口有两位业主。",
    lines: [
      "港口于五月启用。业主 A. Smith 与 B. Jones 各持有港口 40% 的股份。",
      "二号码头由 U.S. Government 全额出资建成。码头全年开放。",
      "北码头由 J. K. Rowling 于六月启用。",
    ],
    left: "北码头由 J. K. Rowling 于六月启用。",
    pieces: [
      "港口于五月启用。",
      "业主 A.",
      "Smith 与 B.",
      "Jones 各持有港口 40% 的股份。",
      "二号码头由 U.S.",
      "Government 全额出资建成。",
      "码头全年开放。",
    ],
    noClaim: ["业主 A.", "二号码头由 U.S."],
    edit: "Jones",
    whole: "业主 A. Smith 与 B. Harper Jones 各持有港口 40% 的股份。",
  },
};

type Checked = Pick<MindClient, "doc" | "blocks" | "settled"> | FileCheckClient;

/**
 * Leaves a check as an earlier version did: a result on each piece it cut, with `left`'s and those
 * in `noClaim` left out.
 */
function leaveAsCheckedBefore(client: Checked, left: string, noClaim: readonly string[]): void {
  const [any] = markedSentences(client.blocks);
  const settings = client.doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const record = readMindCheck(settings);
  if (!any || !record) throw new Error("Nothing was checked.");
  const verification = verificationOf(client.doc);
  const piecesOf = (text: string) =>
    earlierSentenceSpans(text).map(({ from, to }) => ({
      from,
      to,
      words: text.slice(from, to),
    }));
  client.doc.transact(() => {
    for (const { element } of textBlocks(client.blocks)) {
      const text = element.toArray().map(plainText).join("");
      if (text === left) continue;
      for (const node of element.toArray())
        if (node instanceof Y.XmlText) node.format(0, node.length, withoutChecks(node));
      for (const { from, to, words } of piecesOf(text)) {
        if (noClaim.includes(words)) continue;
        markSentence(element, from, to, {
          ...any.check,
          id: crypto.randomUUID(),
          text: words,
          parts: (any.check.parts ?? []).map((part) => ({
            ...part,
            span: { start: 0, end: words.length },
          })),
        });
      }
    }
    writeMindCheck(settings, {
      ...record,
      skipped: [...piecesOf(left).map(({ words }) => words), ...noClaim].map(sentenceKey),
    });
  });
  if (verification)
    client.doc.transact(() => {
      for (const sentence of everySentence(client.blocks, { headings: true })) {
        const mark = markedSentences(client.blocks).find(
          ({ element, from }) => element === sentence.element && from === sentence.from,
        );
        if (mark)
          updateChecks(client.blocks, new Set([mark.check.id]), (check) => ({
            ...check,
            judgedWith: { file: judgedWithOf(sentence, verification) },
          }));
      }
    });
}

/** The app closed on a file checked by an earlier version, and opened again after the update. */
async function reopenedOn(dataDir: string, client: FileCheckClient, answer: Verdict) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const checkId = client.targetId.replace(/^file:/, "");
  try {
    db.run("DELETE FROM file_check_updates WHERE check_id = ?", [checkId]);
    db.run("UPDATE file_checks SET doc = ? WHERE id = ?", [
      Y.encodeStateAsUpdate(client.doc),
      checkId,
    ]);
  } finally {
    db.close();
  }
  return checkingCore(answer, dataDir);
}

const plainText = (node: unknown): string =>
  node instanceof Y.XmlText
    ? node
        .toDelta()
        .map(({ insert }: { insert?: unknown }) => String(insert))
        .join("")
    : "";

const withoutChecks = (node: Y.XmlText): Record<string, null> =>
  Object.fromEntries(
    (node.toDelta() as { attributes?: object }[])
      .flatMap(({ attributes }) => Object.keys(attributes ?? {}).filter(isCheckKey))
      .map((key) => [key, null]),
  );

const saidBy = (client: Checked) => resultsIn(client).map(({ sentence }) => sentence);

describe.each(["en", "zh-CN"] as const)("a check made before the update (%s)", (language) => {
  const { fact, lines, left, pieces, noClaim, edit, whole } = PARAGRAPHS[language];

  const wordOf = (words: readonly string[]) =>
    wordFile({ body: words.map((line) => paragraph(run(line))).join("") });

  const checkedFile = async () => {
    const files = await checkedFilesCore(fact, answer);
    const path = await writeSourceFile(files.files, "Report.docx", wordOf(lines));
    const { check, document } = await files.checked(path);
    const item: CheckItem = { kind: "file", documentId: document.id };
    return { ...files, path, client: check, item, id: check.targetId, documentId: document.id };
  };

  const checkedNote = async () => {
    const files = await checkedFilesCore(fact, answer);
    const mind = await files.core.createMind({ title: "Harbour", folderId: files.coast.id });
    const client = await connectToMind(files.core, mind.id);
    writeMind(
      client,
      lines.map((line) => note(line)),
    );
    await client.settled();
    const item: CheckItem = { kind: "note", mindId: mind.id };
    await files.press(item);
    return { ...files, client, item, id: mind.id };
  };

  const answer = (text: string) => (text === left ? "nothing to check" : "not found");

  /** Nothing in it waits for a check, in the core or the editor, and pressing Check asks nothing. */
  const expectKept = async ({
    core,
    coast,
    client,
    item,
    id,
    asked,
    press,
    judged,
  }: Pick<Awaited<ReturnType<typeof checkedNote>>, "core" | "coast" | "id" | "asked" | "press"> & {
    client: MindClient | FileCheckClient;
    item: CheckItem;
    judged: readonly string[];
  }) => {
    expect(saidBy(client)).toEqual(judged);
    expect(claimSpans(readMind(client), null).map(({ sentence }) => sentence.text)).toEqual(judged);
    const { state, health } = await countsOf(core, client, id, coast.id);
    expect(state).toMatchObject({ kind: "needs-look", notChecked: 0, look: judged.length });
    expect(health).toMatchObject({ toCheck: [], recheck: [], checkable: judged.length });
    asked.sentences.length = 0;
    await press(item);
    expect(asked.sentences).toEqual([]);
    expect(saidBy(client)).toEqual(judged);
  };

  test("stays on its words in a Note, and an edited sentence is asked about whole", async () => {
    const checked = await checkedNote();
    const { client, item, asked, press } = checked;
    expect(asked.sentences).toHaveLength(5);
    leaveAsCheckedBefore(client, left, []);
    await client.settled();
    await expectKept({ ...checked, judged: pieces });

    client.doc.transact(() => {
      for (const { element } of textBlocks(client.blocks)) {
        const [words] = element.toArray();
        const at = plainText(words).indexOf(edit);
        if (words instanceof Y.XmlText && at >= 0) words.insert(at, "Harper ");
      }
    });
    await client.settled();
    expect(claimSpans(readMind(client), null).map(({ sentence }) => sentence.text)).toContain(
      whole,
    );
    await press(item);
    expect(asked.sentences).toEqual([whole]);
  });

  test("stays on its words in a file, and only what its next version changes is asked about", async () => {
    const before = await checkedFile();
    expect(before.asked.sentences).toHaveLength(5);
    leaveAsCheckedBefore(before.client, left, noClaim);
    before.core.close();
    const { path, item, id, coast, documentId } = before;
    const { core, asked, press } = await reopenedOn(before.dataDir, before.client, answer);
    const client = await connectToFileCheck(core, documentId);
    const judged = pieces.filter((piece) => !noClaim.includes(piece));
    await expectKept({ core, asked, press, item, id, coast, client, judged });

    await writeFile(path, wordOf(lines.map((line) => line.replace(edit, `Harper ${edit}`))));
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The next version wasn't added.");
    await press(item);
    const next = await connectToFileCheck(core, document.id);
    expect(next.targetId).not.toBe(client.targetId);
    expect(asked.sentences).toEqual([whole]);
    expect(saidBy(next)).toEqual([judged[0], whole, ...judged.slice(3)]);
  });
});
