/**
 * The words typed in a Note's box, or in Home's, and not sent yet, kept through a restart (#5047).
 * They stay in the window's own store on this computer, apart from the Library, so no export,
 * search or connected AI reads them, and go once they are sent, the box is emptied or their Note
 * is deleted for good. Each box has its own key: a window never writes over what another holds.
 */
import type { SearchScope } from "../../core/api";
import { storedSearchScope } from "../../shared/searchScope";
import { core } from "./core";
import { logCaught } from "./errorLog";
import { useHomeView } from "./home";
import { setNoteDraft, useNoteColumns } from "./noteConversations";
import { storedIn } from "./storedInWindow";

const NOTE = "incarnamind.unsent.note.";
const HOME = "incarnamind.unsent.home";

const stored = storedIn(
  () => localStorage,
  (key) => (key.startsWith(NOTE) ? `${NOTE}*` : key),
);

function noteIds(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(NOTE))
      .map((key) => key.slice(NOTE.length));
  } catch {
    return [];
  }
}

function wordsOf(mindId: string): string {
  const words = stored.read(NOTE + mindId);
  return typeof words === "string" ? words : "";
}

function ofHome(): { askWords: string; askScope: SearchScope | null } {
  const kept = stored.read(HOME);
  const { words, scope } = (kept ?? {}) as { words?: unknown; scope?: unknown };
  return typeof words === "string" && words !== ""
    ? { askWords: words, askScope: storedSearchScope(scope) }
    : { askWords: "", askScope: null };
}

/** Drops the words of the Notes that are gone for good, whatever window or start deleted them. */
export async function dropUnsentOfGoneNotes(): Promise<void> {
  const ids = noteIds();
  if (ids.length === 0) return;
  const [minds, deleted] = await Promise.all([core.listMinds(), core.listDeleted()]);
  const there = new Set([...minds, ...deleted].map(({ id }) => id));
  for (const id of ids) {
    if (there.has(id)) continue;
    setNoteDraft(id, "");
    stored.write(NOTE + id, null);
  }
}

/** Puts back the words left in each box, and keeps them as they change. */
export function installUnsentWords(): void {
  for (const id of noteIds())
    if (!useNoteColumns.getState().draftByMind[id]) setNoteDraft(id, wordsOf(id));
  if (useHomeView.getState().askWords === "") {
    const home = ofHome();
    if (home.askWords !== "") useHomeView.setState(home);
  }

  // Words another window typed are never written back: a late echo would undo what it typed since.
  let taking = false;
  useNoteColumns.subscribe(({ draftByMind: now }, { draftByMind: before }) => {
    if (taking || now === before) return;
    for (const id of new Set([...Object.keys(before), ...Object.keys(now)]))
      if (now[id] !== before[id]) stored.write(NOTE + id, now[id] ?? null);
  });
  useHomeView.subscribe((now, before) => {
    if (taking) return;
    if (now.askWords === before.askWords && now.askScope === before.askScope) return;
    if (now.askWords !== "") stored.write(HOME, { words: now.askWords, scope: now.askScope });
    else if (before.askWords !== "") stored.write(HOME, null);
  });
  // A box shown in two windows holds one text: what one sends, the other doesn't offer again.
  addEventListener("storage", ({ key, storageArea }) => {
    if (storageArea !== localStorage) return;
    taking = true;
    try {
      if (key === HOME) useHomeView.setState(ofHome());
      else if (key?.startsWith(NOTE))
        setNoteDraft(key.slice(NOTE.length), wordsOf(key.slice(NOTE.length)));
    } finally {
      taking = false;
    }
  });

  core.on("deleted.changed", () => {
    dropUnsentOfGoneNotes().catch(logCaught);
  });
  dropUnsentOfGoneNotes().catch(logCaught);
}
