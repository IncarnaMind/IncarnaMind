import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { earlierCheckCommentIds } from "../../../core/documents/formats/docxEarlierComments";
import { type DocxComment, placeComments } from "./docxPages";

/** The `w:id` of each comment an earlier check left in the file: none when they can't be read, so all are shown. */
export const readEarlierCheck = (bytes: Uint8Array): Promise<ReadonlySet<string>> =>
  earlierCheckCommentIds(bytes).catch((error: unknown) => {
    console.error("viewer.docx.earlierComments", error);
    return new Set<string>();
  });

/** The words docx-preview washes for each comment in `ids`, out of the highlight or back in it. */
function wash(name: string, ids: ReadonlySet<string>, ranges: Set<AbstractRange>, on: boolean) {
  const highlight = globalThis.CSS?.highlights?.get(name);
  if (!highlight) return;
  if (on) {
    for (const range of ranges) highlight.add(range);
    return;
  }
  for (const range of [...highlight]) {
    // docx-preview starts a comment's range at a node that names it.
    const id = /^start of comment #(\S+)/.exec(range.startContainer.nodeValue ?? "")?.[1];
    if (id === undefined || !ids.has(id)) continue;
    ranges.add(range);
    highlight.delete(range);
  }
}

/**
 * The notes in a drawn Word file's margin: those an earlier check left in it stay out, with the
 * wash on their words, until `toggle`. `take` sorts the notes taken out of newly drawn pages.
 */
export function useDocxNotes({
  notes,
  className,
  earlierIds,
  host,
  drawn,
  zoom,
}: {
  /** The notes in the margin now. */
  notes: RefObject<DocxComment[]>;
  className: string;
  earlierIds: ReadonlySet<string>;
  host: RefObject<HTMLElement | null>;
  drawn: boolean;
  zoom: number;
}): {
  take(all: DocxComment[]): void;
  earlier: { count: number; open: boolean; toggle(): void };
} {
  const all = useRef<DocxComment[]>([]);
  const hidden = useRef(new Set<AbstractRange>());
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const show = useCallback(
    (on: boolean) => {
      const kept = all.current.filter((each) => !earlierIds.has(each.id));
      for (const each of all.current) if (!on && earlierIds.has(each.id)) each.note.remove();
      notes.current = on ? all.current : kept;
      setCount(all.current.length - kept.length);
      setOpen(on);
      wash(`${className}-comments`, earlierIds, hidden.current, on);
    },
    [notes, className, earlierIds],
  );
  const take = useCallback(
    (taken: DocxComment[]) => {
      all.current = taken;
      hidden.current.clear();
      show(false);
    },
    [show],
  );
  // Placed again as the pages zoom, and as more are shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `open` and `count` say `notes` changed
  useLayoutEffect(() => {
    if (drawn) host.current?.classList.toggle("docx-view--notes", notes.current.length > 0);
    const wrapper = host.current?.querySelector<HTMLElement>(`.${className}-wrapper`);
    if (!wrapper || !drawn || notes.current.length === 0) return;
    placeComments(wrapper, notes.current, zoom);
  }, [drawn, zoom, open, count]);
  return { take, earlier: { count, open, toggle: () => show(!open) } };
}
