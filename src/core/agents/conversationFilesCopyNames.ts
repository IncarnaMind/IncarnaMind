import type { HeldLayout } from "./conversationFilesPublish";

/**
 * The names of a conversation's copies as they stand in running text without a path: "Budget.txt"
 * for the User's workbook "Budget" (#5080). The User has no such file, so the text shows the
 * Document's or Note's own name instead.
 */

/** A copy, and what the User knows it by; null keeps its name, as for a Document that is a .txt. */
export interface CopyName {
  readonly file: string;
  readonly shown: string | null;
}

export interface CopyNames {
  /** What a copy named exactly `name` is called; null for any other name, or one that stays. */
  shownFor(name: string): string | null;
  /** The copy's name that ends at `end` and starts at `from` or later, the longest there is. */
  endingAt(text: string, from: number, end: number): { start: number; shown: string } | null;
  /** Where a copy's name begins that `line` may still be in the middle of; -1 for nowhere. */
  begunAt(line: string): number;
}

const TXT_FILE = /\.txt$/i;
const JOINS = /[\p{L}\p{N}_./\\-]/u;
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether a name can start at `at`: not inside a word or a path, though Chinese has no spaces. */
function startsAt(text: string, at: number): boolean {
  const [before, first] = [text[at - 1], text[at] ?? ""];
  if (before === undefined || !JOINS.test(before)) return true;
  return NO_SPACES.test(before) || (/\p{L}/u.test(before) && NO_SPACES.test(first));
}

/** `stays`: whether the User wrote this name, asked only once it is met. */
export function copyNamesOf(
  copies: Iterable<CopyName>,
  stays: (file: string) => boolean,
): CopyNames {
  const byFile = new Map<string, string | null>();
  for (const { file, shown } of copies) {
    // Two Folders can each hold a "Budget.txt": which of the two is meant can't be told.
    byFile.set(file, byFile.has(file) && byFile.get(file) !== shown ? null : shown);
  }
  const files = [...byFile].flatMap(([file, shown]) => (shown === null ? [] : [file])).sort();
  const longest = [...byFile.keys()].reduce((most, file) => Math.max(most, file.length), 0);
  const isBegun = (words: string): boolean => {
    let [low, high] = [0, files.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((files[middle] ?? "") < words) low = middle + 1;
      else high = middle;
    }
    return files[low]?.startsWith(words) === true;
  };
  const shownFor = (name: string): string | null => {
    const shown = byFile.get(name) ?? null;
    return shown === null || stays(name) ? null : shown;
  };
  return {
    shownFor,
    endingAt(text, from, end) {
      for (let start = Math.max(from, end - longest); start < end; start += 1) {
        const name = text.slice(start, end);
        if (!byFile.has(name) || !startsAt(text, start)) continue;
        const shown = shownFor(name);
        return shown === null ? null : { start, shown };
      }
      return null;
    },
    begunAt(line) {
      for (let start = Math.max(0, line.length - longest); start < line.length; start += 1) {
        if (startsAt(line, start) && isBegun(line.slice(start))) return start;
      }
      return -1;
    },
  };
}

const fileOfPath = (relPath: string): string => relPath.slice(relPath.lastIndexOf("/") + 1);

function* copiesOf(
  saved: Pick<HeldLayout, "plan" | "bindings">,
  fileNames: ConversationCopyNamesDeps["fileNames"],
): Generator<CopyName> {
  const named = fileNames(
    saved.plan.entries.flatMap((entry) => (entry.kind === "document" ? [entry.documentId] : [])),
  );
  const now = new Set<string>();
  for (const entry of saved.plan.entries) {
    const file = fileOfPath(entry.relPath);
    now.add(file);
    if (entry.kind === "note") {
      yield { file, shown: entry.title };
      continue;
    }
    const own = named.get(entry.documentId);
    const isTxt = own === undefined ? entry.documentKind === "text" : TXT_FILE.test(own);
    yield { file, shown: isTxt ? null : entry.name };
  }
  // A copy from earlier in the conversation, whose Document has since been renamed or moved.
  const earlier = [...saved.bindings.values()].filter((each) => !now.has(fileOfPath(each.relPath)));
  const before = fileNames(earlier.map(({ binding }) => binding.documentId));
  for (const { relPath, binding } of earlier) {
    const isTxt = TXT_FILE.test(before.get(binding.documentId) ?? "");
    yield { file: fileOfPath(relPath), shown: isTxt ? null : binding.name };
  }
}

export interface ConversationCopyNamesDeps {
  saved(conversationId: string): Pick<HeldLayout, "plan" | "bindings" | "mindId"> | undefined;
  /** Documents' file names with their extension, by id. */
  fileNames(documentIds: readonly string[]): ReadonlyMap<string, string>;
  /** Whether the User wrote `words` in a request of the conversation. */
  asked(conversationId: string, words: string): boolean;
  noteText(mindId: string): string;
}

/** Each conversation's copy names, worked out once for a layout and asked for with every word. */
export function createConversationCopyNames(deps: ConversationCopyNamesDeps) {
  const held = new Map<
    string,
    { plan: HeldLayout["plan"]; copies: CopyName[]; byNote: Map<string, CopyNames> }
  >();
  return {
    /** `mindId`: the Note the text goes into, when it isn't the conversation's own. */
    of(conversationId: string, mindId?: string): CopyNames | null {
      const saved = deps.saved(conversationId);
      if (!saved) return null;
      let known = held.get(conversationId);
      if (known?.plan !== saved.plan) {
        known = {
          plan: saved.plan,
          copies: [...copiesOf(saved, deps.fileNames)],
          byNote: new Map(),
        };
        held.set(conversationId, known);
      }
      const note = mindId ?? saved.mindId;
      let names = known.byNote.get(note);
      if (!names) {
        const written = new Map<string, boolean>();
        names = copyNamesOf(known.copies, (file) => {
          let stays = written.get(file);
          if (stays === undefined) {
            stays =
              deps.asked(conversationId, file) ||
              deps.noteText(note).replaceAll("\\", "").includes(file);
            written.set(file, stays);
          }
          return stays;
        });
        known.byNote.set(note, names);
      }
      return names;
    },
    /** What the User wrote may have changed: a new request, or a cleared conversation. */
    forget(conversationId: string): void {
      held.delete(conversationId);
    },
  };
}
