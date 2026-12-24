import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { createElement, nodeOf } from "../../../src/core/answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
} from "../../../src/core/api";
import type { NodeJSON } from "../../../src/shared/blockJson";
import type { CallId } from "./call";
import type { NoteEntry } from "./noteEntries";
import { scoreNote } from "./score";
import { TRUTH } from "./truth";

/** What the User did to the first notes before Write notes is pressed again (#3602). */
export interface UsersEdits {
  /** The tasks ticked as done, by their truth item. */
  ticked: string[];
  reworded: { item: string; words: string } | null;
}

export interface AfterAgain {
  item: string;
  what: string;
  did: "ticked" | "reworded";
  /** Every place the note lists it now. */
  places: { text: string; box: "done" | "open" | "none"; usersWords: boolean }[];
}

const textOf = (node: NodeJSON): string => node.text ?? (node.content ?? []).map(textOf).join("");
const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const WORDS = { en: " (ask Sam first)", zh: "（先问一下小吴）" };

/** As the editor makes a list a checklist: every list and paragraph in it is a new Block. */
function asChecklist(list: NodeJSON, ticked: ReadonlySet<string>): NodeJSON {
  return {
    type: "taskList",
    attrs: { [BLOCK_ID_ATTRIBUTE]: randomUUID() },
    content: (list.content ?? []).map((item) => ({
      type: "taskItem",
      attrs: { checked: item.attrs?.checked === true || ticked.has(squeezed(textOf(item))) },
      content: (item.content ?? []).map((each) => ({
        ...each,
        attrs: { ...each.attrs, [BLOCK_ID_ATTRIBUTE]: randomUUID() },
      })),
    })),
  };
}

/**
 * The User makes the list under a heading of tasks a checklist, ticks two of them and adds words to a third. A
 * task written with others in one item is left alone: ticking it would say more than that task.
 */
export function editAsUser(
  snapshot: Pick<MindContentSnapshot, "state">,
  notes: { call: CallId; heldOn: string; entries: NoteEntry[] },
): { edits: UsersEdits; update: Uint8Array } | null {
  const { must } = scoreNote({ ...notes, seconds: 0 });
  const listed = new Set(notes.entries.flatMap((each) => (each.listed ? [each.text] : [])));
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Uint8Array.from(snapshot.state));
    const before = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const lists = blocks
      .toArray()
      .flatMap((element, at) =>
        element instanceof Y.XmlElement && LISTS.has(element.nodeName)
          ? [{ at, list: nodeOf(element) }]
          : [],
      )
      .map(({ at, list }) => {
        const items = (list.content ?? []).map((item) => squeezed(textOf(item)));
        const alone = must.flatMap(({ item, entry }) =>
          item.kind === "task" &&
          entry &&
          listed.has(entry) &&
          items.includes(entry) &&
          must.filter((each) => each.entry === entry).length === 1
            ? [{ id: item.id, text: entry }]
            : [],
        );
        return { at, list, alone };
      });
    const chosen = lists.toSorted((a, b) => b.alone.length - a.alone.length)[0];
    if (!chosen || chosen.alone.length < 3) return null;
    const [first, second, third] = chosen.alone;
    if (!first || !second || !third) return null;
    const words = notes.call.startsWith("zh") ? WORDS.zh : WORDS.en;
    const checklist = asChecklist(chosen.list, new Set([first.text, second.text]));
    const reworded = checklist.content?.find((item) => squeezed(textOf(item)) === third.text);
    reworded?.content?.[0]?.content?.push({ type: "text", text: words });
    doc.transact(() => {
      blocks.delete(chosen.at, 1);
      blocks.insert(chosen.at, [createElement(checklist)]);
    });
    return {
      edits: {
        ticked: [first.id, second.id],
        reworded: { item: third.id, words: words.trim() },
      },
      update: Y.encodeStateAsUpdate(doc, before),
    };
  } finally {
    doc.destroy();
  }
}

/** Where the notes list each task the User touched, once they are written again. */
export function afterAgain(
  call: CallId,
  edits: UsersEdits,
  entries: readonly NoteEntry[],
): AfterAgain[] {
  const placesOf = (id: string): AfterAgain | null => {
    const item = TRUTH[call].items.find((each) => each.id === id);
    if (!item) return null;
    const words = edits.reworded?.item === id ? edits.reworded.words : null;
    return {
      item: id,
      what: item.what,
      did: words === null ? "ticked" : "reworded",
      places: entries
        .filter((entry) => entry.listed && item.about.every((each) => each.test(entry.text)))
        .map((entry) => ({
          text: entry.text,
          box:
            entry.done === undefined || entry.done === null ? "none" : entry.done ? "done" : "open",
          usersWords: words !== null && entry.text.includes(words),
        })),
    };
  };
  return [...edits.ticked, ...(edits.reworded ? [edits.reworded.item] : [])].flatMap(
    (id) => placesOf(id) ?? [],
  );
}

/** Kept once, as the User left it. */
export const isKept = ({ did, places }: AfterAgain): boolean =>
  places.length === 1 &&
  places.every((each) => (did === "ticked" ? each.box === "done" : each.usersWords));
