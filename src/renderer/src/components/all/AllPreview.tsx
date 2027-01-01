import { useEffect, useState } from "react";
import { plainText } from "../../../../shared/plainText";
import type { AllItem } from "../../allItems";
import { core } from "../../core";
import { logCaught } from "../../errorLog";

/** As much of the first page as a card shows. */
const KEPT = 240;

/** Each Document's first words, by version: read once, as its card first shows (#4169). */
const firstWords = new Map<string, Promise<string>>();

function wordsOf(documentId: string, contentHash: string): Promise<string> {
  const key = `${documentId}:${contentHash}`;
  let words = firstWords.get(key);
  if (!words) {
    words = core
      .readVersionText({ documentId, contentHash, pageFrom: 1, pageTo: 1 })
      .then((text) =>
        plainText((text?.pages ?? []).map((page) => page.text).join("\n")).slice(0, KEPT),
      )
      .catch((error: unknown) => {
        firstWords.delete(key);
        logCaught(error);
        return "";
      });
    firstWords.set(key, words);
  }
  return words;
}

function useFirstWords(item: AllItem): string {
  const documentId = item.ref.kind === "document" ? item.ref.id : null;
  const contentHash = item.status === "ready" ? item.contentHash : null;
  const [preview, setPreview] = useState<{ contentHash: string; words: string } | null>(null);
  useEffect(() => {
    if (!documentId || !contentHash) return;
    let current = true;
    void wordsOf(documentId, contentHash).then((words) => {
      if (current) setPreview({ contentHash, words });
    });
    return () => {
      current = false;
    };
  }, [documentId, contentHash]);
  return preview?.contentHash === contentHash ? preview.words : "";
}

/** The words after a first line that only repeats the name the card already shows in bold. */
const afterName = (words: string, name: string): string =>
  words.toLowerCase().startsWith(`${name.toLowerCase()} `) ? words.slice(name.length + 1) : words;

const frameClass = "h-full overflow-hidden rounded-t-sm border border-b-0 border-rule bg-sheet";

/**
 * A card's picture of the item: a page with its first lines for a Note, a meeting or a Document, a
 * slide for a deck, a sheet's grid for a workbook. Drawn from text, never from the file itself.
 */
export function AllPreview({ item, snippet }: { item: AllItem; snippet: string | undefined }) {
  const words = useFirstWords(item);
  return (
    <div
      aria-hidden="true"
      data-testid="all-preview"
      className="min-h-0 flex-1 overflow-hidden border-b border-rule bg-wash px-3.5 pt-2.5"
    >
      {item.kind === "pptx" ? (
        <div
          className={`${frameClass} flex items-center justify-center px-3 text-center text-small text-ink`}
        >
          <span className="line-clamp-2">{item.name}</span>
        </div>
      ) : item.kind === "xlsx" || item.kind === "csv" ? (
        <div className={`${frameClass} all-sheet-grid`} />
      ) : (
        <div className={`${frameClass} px-2.5 py-1.5 text-small leading-[16px] text-ink-secondary`}>
          <b className="mb-0.5 block truncate font-semibold text-ink">{item.name}</b>
          <span className="line-clamp-2">
            {item.ref.kind === "mind" ? (snippet ?? "") : afterName(words, item.name)}
          </span>
        </div>
      )}
    </div>
  );
}
