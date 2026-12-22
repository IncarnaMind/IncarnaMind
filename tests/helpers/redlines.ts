/**
 * Word version redlines (#1259) compared with the two drafts' own Notes. What a Note shows is
 * listed here on its own, not with the comparison's code, so the one can find the other wrong.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import * as Y from "yjs";
import type { Core, Document } from "../../src/core";
import { MIND_CONTENT_FIELD } from "../../src/core/api";
import { resolveProposals } from "../../src/shared/proposals";
import { createTempDataFolder } from "./core";
import { importWordMind } from "./wordMinds";

/** What of a node names it or its place in a file, or is only how the file sets it. */
const NOT_SHOWN = new Set(["id", "proposal", "wordLook", "source", "hash", "includeInContext"]);
const MARKS_NOT_SHOWN = new Set(["wordRun", "wordTab", "comment"]);

const inOrder = (value: object) =>
  Object.entries(value)
    .filter(([, each]) => each !== null && each !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));

function childrenAsShown(node: Y.XmlFragment | Y.XmlElement): string[] {
  const shown: (string | { words: string; marks: string })[] = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const { insert, attributes } of child.toDelta() as {
        insert: string;
        attributes?: Record<string, object>;
      }[]) {
        const marks = JSON.stringify(
          inOrder(attributes ?? {})
            .map(([key, value]) => [key.split("--")[0], inOrder(value ?? {})])
            .filter(([key]) => !MARKS_NOT_SHOWN.has(String(key))),
        );
        const last = shown.at(-1);
        if (typeof last === "object" && last.marks === marks) last.words += insert;
        else shown.push({ words: insert, marks });
      }
    } else if (child instanceof Y.XmlElement) {
      const kind: unknown = child.getAttribute("kind");
      if (child.nodeName === "wordAtom" && (kind === "bookmark" || kind === "range")) continue;
      shown.push(asShown(child));
    }
  }
  return shown.map((each) =>
    typeof each === "string" ? each : `${JSON.stringify(each.words)}${each.marks}`,
  );
}

/** A Block as a Note shows it, all the way down. */
export function asShown(element: Y.XmlElement): string {
  const attributes = inOrder(element.getAttributes())
    .filter(([name]) => !NOT_SHOWN.has(name))
    .map(([name, value]) =>
      name === "info"
        ? [name, inOrder(value as object).filter(([key]) => key !== "looks")]
        : [name, value],
    );
  return `<${element.nodeName} ${JSON.stringify(attributes)}>${childrenAsShown(element).join("")}</>`;
}

export const blocksOf = (doc: Y.Doc): Y.XmlElement[] =>
  doc
    .getXmlFragment(MIND_CONTENT_FIELD)
    .toArray()
    .filter((block): block is Y.XmlElement => block instanceof Y.XmlElement);

export const shownOf = (doc: Y.Doc): string[] => blocksOf(doc).map(asShown);

/** A copy of the Note with all its changes accepted, or rejected. */
export function decidedCopy(doc: Y.Doc, outcome: "accept" | "reject"): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  copy.transact(() =>
    resolveProposals(copy.getXmlFragment(MIND_CONTENT_FIELD), () => true, outcome),
  );
  return copy;
}

/** The changes in a Note by id: whether each is of whole Blocks, items or rows, or of words. */
export function changesOf(doc: Y.Doc): Map<string, "words" | "whole"> {
  const changes = new Map<string, "words" | "whole">();
  const visit = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        for (const { attributes } of child.toDelta() as {
          attributes?: Record<string, unknown>;
        }[]) {
          for (const [mark, value] of Object.entries(attributes ?? {})) {
            const id = (value as { id?: unknown } | null)?.id;
            if (mark.startsWith("proposal") && typeof id === "string") changes.set(id, "words");
          }
        }
      } else if (child instanceof Y.XmlElement) {
        const proposal = child.getAttribute("proposal") as unknown as { id: string } | undefined;
        if (proposal) {
          const words = child.nodeName === "hardBreak";
          changes.set(proposal.id, words ? "words" : "whole");
        }
        visit(child);
      }
    }
  };
  visit(doc.getXmlFragment(MIND_CONTENT_FIELD));
  return changes;
}

const hasChange = (block: Y.XmlElement): boolean => {
  const doc = new Y.Doc();
  doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [block.clone()]);
  return changesOf(doc).size > 0;
};

/** The Blocks of a redline with nothing in them to decide, as shown. */
export const unmarkedOf = (doc: Y.Doc): string[] =>
  blocksOf(doc)
    .filter((block) => !hasChange(block))
    .map(asShown);

export async function noteOf(core: Core, mindId: string): Promise<Y.Doc> {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, (await core.openMind(mindId)).state);
  return doc;
}

export interface Drafts {
  document: Document;
  earlierHash: string;
  /** Each draft's own Note, with the changes tracked in its file accepted. */
  first: Y.Doc;
  second: Y.Doc;
}

/** Imports two drafts of one Word file, the second as a new version of the first. */
export async function importDrafts(core: Core, one: Buffer, two: Buffer): Promise<Drafts> {
  const folder = await createTempDataFolder();
  const paths = await Promise.all(
    [one, two].map(async (bytes, at) => {
      const path = join(folder, String(at), "Agreement.docx");
      await mkdir(join(folder, String(at)));
      await writeFile(path, bytes);
      return path;
    }),
  );
  const known = new Set((await core.listDocuments()).map((each) => each.id));
  /** The Document once read, with or without words in it, and no longer as draft `not`. */
  const read = async (not?: string): Promise<Document> =>
    vi.waitFor(
      async () => {
        const found = (await core.listDocuments()).find((each) => !known.has(each.id));
        if (!found || found.contentHash === not || !["ready", "no-text"].includes(found.status))
          throw new Error(`the draft is ${found?.status}`);
        return found;
      },
      { timeout: 10_000, interval: 10 },
    );
  const open = { origin: "own", folderId: null, addOriginal: true } as const;
  const first = await importWordMind(core, { ...open, path: paths[0] as string });
  const { id, contentHash } = await read();
  const second = await importWordMind(core, {
    ...open,
    path: paths[1] as string,
    newVersionOf: id,
  });
  return {
    document: await read(contentHash),
    earlierHash: contentHash,
    first: decidedCopy(first.client.doc, "accept"),
    second: decidedCopy(second.client.doc, "accept"),
  };
}
