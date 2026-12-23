import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { SearchScope, UnreadFile } from "../../core/api";
import { checkSearchedNarrowerThanAll } from "../../shared/claimChecks";
import { checkUnreadOf, observeCheckUnread, unreadAskKey } from "../../shared/unreadFiles";
import { core } from "./core";
import { claimChecksToken, type ShownClaim, shownClaims } from "./editor/claimChecks";
import { useAppStore } from "./store";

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

const allRequestsCache = new WeakMap<object, string>();
const narrowRequestsCache = new WeakMap<object, string>();

function requestsOfClaims(
  token: object,
  claims: readonly ShownClaim[],
  narrowerThanAll: boolean,
): string {
  const cache = narrowerThanAll ? narrowRequestsCache : allRequestsCache;
  const known = cache.get(token);
  if (known !== undefined) return known;
  const requests = [
    ...new Set(
      claims
        .filter((claim) => !narrowerThanAll || checkSearchedNarrowerThanAll(claim.check.scope))
        .map((claim) => claim.check.request),
    ),
  ]
    .filter((request) => request !== "")
    .sort()
    .join(" ");
  cache.set(token, requests);
  return requests;
}

/**
 * What was unread when the checks the Mind's marks name started, not what is unread now.
 * `narrowerThanAll`: only the checks that looked in a scope narrower than all Documents.
 */
export function useCheckUnread(
  editor: Editor,
  doc: Y.Doc,
  { narrowerThanAll = false }: { narrowerThanAll?: boolean } = {},
): UnreadFile[] {
  const requests = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      requestsOfClaims(
        claimChecksToken(current.state),
        shownClaims(current.state),
        narrowerThanAll,
      ),
  });
  return useUnreadOf(doc, requests);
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
