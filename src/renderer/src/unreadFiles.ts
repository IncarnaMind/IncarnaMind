import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import type { SearchScope, UnreadFile } from "../../core/api";
import { checkUnreadOf, observeCheckUnread, unreadAskKey } from "../../shared/unreadFiles";
import { core } from "./core";
import { claimChecksToken, type ShownClaim, shownClaims } from "./editor/claimChecks";
import { useAppStore } from "./store";
import { keepAmber, requestsOf, restOn } from "./unreadInChecks";

const EMPTY_UNREAD: UnreadFile[] = [];

/**
 * The files in a Search scope that couldn't be read (#740): asked of the core,
 * and again when what could change them does (`unreadAskKey`). Empty until it
 * answers for the current scope, and when everything was read.
 */
export function useUnreadFiles(scope: SearchScope | null | "none"): UnreadFile[] {
  const [loaded, setLoaded] = useState<{ wanted: string; files: UnreadFile[] } | null>(null);
  const state = useAppStore((store) =>
    unreadAskKey(store.documents, store.linkedFolders, store.library),
  );
  const wanted = scope === "none" ? "none" : JSON.stringify(scope);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `state` is when to ask again.
  useEffect(() => {
    if (wanted === "none") {
      setLoaded(null);
      return;
    }
    let current = true;
    core
      .listUnreadFiles(JSON.parse(wanted) as SearchScope | null)
      .then((found) => {
        if (current) setLoaded({ wanted, files: found });
      })
      .catch(() => {
        // Nothing to say when it can't be asked: no line is better than a wrong one.
        if (current) setLoaded({ wanted, files: EMPTY_UNREAD });
      });
    return () => {
      current = false;
    };
  }, [wanted, state]);
  return wanted !== "none" && loaded?.wanted === wanted ? loaded.files : EMPTY_UNREAD;
}

interface CheckedWith {
  requests: string;
  narrow: string;
  sources: string;
}
const checkedWithCache = new WeakMap<object, CheckedWith>();

/** What the checks of the shown sentences go by, each list as one string, so a change shows as one. */
function checkedWith(token: object, claims: readonly ShownClaim[]): CheckedWith {
  const known = checkedWithCache.get(token);
  if (known !== undefined) return known;
  const joined = (ids: string[]) => ids.sort().join(" ");
  const read = {
    requests: joined(requestsOf(claims)),
    narrow: joined(requestsOf(claims, true)),
    sources: joined(restOn(claims)),
  };
  checkedWithCache.set(token, read);
  return read;
}

/**
 * What was unread when the checks the Mind's marks name started, not what is unread now, and of
 * it the files that keep the Mind amber (`keepAmber`).
 */
export function useCheckUnread(
  editor: Editor,
  doc: Y.Doc,
): { unread: UnreadFile[]; narrowUnread: UnreadFile[] } {
  const { requests, narrow, sources } = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      checkedWith(claimChecksToken(current.state), shownClaims(current.state)),
  });
  const unread = useUnreadOf(doc, requests);
  const inNarrow = useUnreadOf(doc, narrow);
  const narrowUnread = useMemo(
    () => keepAmber(unread, inNarrow, new Set(sources.split(" "))),
    [unread, inNarrow, sources],
  );
  return { unread, narrowUnread };
}

/** What was unread when the checks of these requests started: their ids, apart by a space. */
export function useUnreadOf(doc: Y.Doc, requests: string): UnreadFile[] {
  const [files, setFiles] = useState<UnreadFile[]>(EMPTY_UNREAD);
  useEffect(() => {
    const read = () => setFiles(checkUnreadOf(doc, requests.split(" ")));
    read();
    return observeCheckUnread(doc, read);
  }, [doc, requests]);
  return files;
}
