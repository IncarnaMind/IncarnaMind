/** Checks as a version before #5013 and #5021 left them, which cut some sentences in the wrong place. */
import { join } from "node:path";
import * as Y from "yjs";
import { DATABASE_FILE } from "../../src/core";
import {
  everySentence,
  markedSentences,
  markSentence,
  updateChecks,
} from "../../src/core/answers/checks/sentences";
import { judgedWithOf } from "../../src/core/answers/checks/standing";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { textBlocks } from "../../src/core/proposals/write";
import { openDatabase } from "../../src/core/storage";
import { isCheckKey } from "../../src/shared/markKeys";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../src/shared/mindCheck";
import { earlierSentenceSpans } from "../../src/shared/sentences";
import { verificationOf } from "../../src/shared/verification";
import { checkingCore, type Verdict } from "./checkedFiles";
import type { FileCheckClient } from "./fileChecks";
import type { MindClient } from "./mindClient";
import { note, writeMind } from "./minds";

type Checked = MindClient | FileCheckClient;

/**
 * Leaves a check as an earlier version did: a result on each piece it cut, with those of `left`, a
 * whole paragraph, and those in `noClaim` left out. `paragraphs` are the file's as that version
 * read them, when it read them differently.
 */
export function leaveAsCheckedBefore(
  client: Checked,
  {
    left = "",
    noClaim = [],
    paragraphs,
  }: { left?: string; noClaim?: readonly string[]; paragraphs?: readonly string[] } = {},
): void {
  const [any] = markedSentences(client.blocks);
  const settings = client.doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const record = readMindCheck(settings);
  if (!any || !record) throw new Error("Nothing was checked.");
  if (paragraphs)
    writeMind(
      client,
      paragraphs.map((text) => note(text)),
    );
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
export async function reopenedOn(dataDir: string, client: FileCheckClient, answer: Verdict) {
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

export const plainText = (node: unknown): string =>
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
