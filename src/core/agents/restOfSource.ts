import type { Citation } from "../api";
import { createAskedAgain, wordsOfLine } from "./askedAgain";
import type { GivenHandles } from "./handleRepair";
import { createRunReadTracker, type RunCallRead } from "./readCoverage";

/** Words that speak of every one of several: "each depot", "各站", "都"; not "平均" or "首都". */
const OF_ALL =
  /\b(?:each|every|everyone|everything|all|both)\b|[各每]|所有|全部|(?<![首成])都(?!市)|(?<![平人年月日])均(?![价值])/iu;

const HANDLE = /\[(?::\d+\.\d+[a-z]{2}|cite:[^\].\s]+\.\d+)\]/g;

/** A Document as one `read_passages` result gives it. */
interface OneRead {
  readonly document: string;
  readonly passages: readonly { readonly text: string }[];
}

const askedAgain = createAskedAgain();

/**
 * What a run must read before it says a source speaks of some and not of all: with a few lines of
 * a call it reported "only for the named depots" of what every manager had asked for (#5036).
 */
export function createRestOfSource(deps: {
  /** The sentence handles this connection was shown. */
  shown: () => ReturnType<GivenHandles["shown"]>;
  /** The Document whole, with its handles; null for one longer than a result holds. */
  inOneRead: (documentId: string) => OneRead | null;
}) {
  const direct = {};
  const reads = createRunReadTracker();
  const hasRead = (documentId: string, { passages }: OneRead): boolean => {
    if (reads.readWhole(documentId)) return true;
    const handles = passages.flatMap(({ text }) => text.match(HANDLE) ?? []);
    if (handles.length === 0) return false;
    const shown = new Set([...deps.shown()].map(({ entry, index }) => entry.shortTag(index)));
    return handles.every((handle) => shown.has(handle));
  };
  return {
    read: (given: readonly RunCallRead[] | undefined) => {
      for (const each of given ?? []) reads.recordRead(each);
    },
    /**
     * The results to land: all but the first "overstated" or "partly supported" of a sentence that
     * speaks of all, resting on a Document this connection hasn't read whole and can in one read.
     */
    readResults<
      R extends { n: number; verdict: string; evidence?: readonly Pick<Citation, "documentId">[] },
    >(
      check: object | undefined,
      results: readonly R[],
      lineOf: (n: number) => string | undefined,
      held: (n: number, documents: string) => void,
    ): R[] {
      const known = new Map<string, string | null>();
      const unread = (documentId: string): string | null => {
        const kept = known.get(documentId);
        if (kept !== undefined) return kept;
        const whole = deps.inOneRead(documentId);
        const name = whole && !hasRead(documentId, whole) ? whole.document : null;
        known.set(documentId, name);
        return name;
      };
      return results.filter(({ n, verdict, evidence = [] }) => {
        if (verdict !== "overstated" && verdict !== "partly-supported") return true;
        const line = lineOf(n);
        if (line === undefined || !OF_ALL.test(wordsOfLine(line))) return true;
        if (askedAgain.has(check ?? direct, line)) return true;
        const documents = [...new Set(evidence.map(({ documentId }) => documentId))].flatMap(
          (documentId) => unread(documentId) ?? [],
        );
        if (documents.length === 0 || !askedAgain.first(check ?? direct, line)) return true;
        held(n, documents.map((name) => `“${name}”`).join(", "));
        return false;
      });
    },
  };
}
