import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useMemo } from "react";
import type * as Y from "yjs";
import { addedCouldChange, newerCouldChange } from "../../../shared/outOfDate";
import {
  closeAdded,
  closedKeys,
  documentsSince,
  setAdded,
  sinceWords,
  useAddedDocuments,
  useClosedAdded,
} from "../addedDocuments";
import { useChecks } from "../checks";
import { ProblemLine } from "../components/ProblemLine";
import { core } from "../core";
import { useLanguage, useT } from "../i18n";
import { startMindCheck, useMindCheck } from "../mindCheck";
import { useAppStore } from "../store";
import { claimChecksToken, type ShownClaim, shownClaims } from "./claimChecks";
import { COUNT_IDLE_MS } from "./WordCount";

const addedChecksCache = new WeakMap<object, string>();

/** The checks a Document added since could change: asked about again when they differ. */
export function addedChecksOf(token: object, claims: readonly ShownClaim[]): string {
  const known = addedChecksCache.get(token);
  if (known !== undefined) return known;
  const checks = claims
    .filter(({ check, shown }) => addedCouldChange(check, shown) || newerCouldChange(check, shown))
    .map((claim) => `${claim.check.id}@${claim.check.checkedAt}`)
    .join(" ");
  addedChecksCache.set(token, checks);
  return checks;
}

/** Keeps which Documents were added or changed since the checks of a Note or a file (`targetId`). */
export function useWatchDocumentsSince(
  targetId: string | null,
  checks: string,
  checking: boolean,
): void {
  const documents = useAppStore((state) =>
    state.status.kind === "ready" ? state.documents : null,
  );
  const library = useAppStore((state) => state.library);
  useEffect(() => {
    if (targetId === null) return;
    if (checks === "" || documents === null || library === null) {
      setAdded(targetId, null);
      return;
    }
    if (checking) return;
    let live = true;
    const timer = setTimeout(() => {
      core
        .documentsAddedSinceChecks(targetId)
        .then((found) => live && setAdded(targetId, found))
        .catch((error: unknown) => {
          console.warn(`Couldn't count the Documents added since ${targetId}'s checks.`, error);
        });
    }, COUNT_IDLE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [checking, checks, documents, library, targetId]);
  useEffect(() => {
    if (targetId !== null) return () => setAdded(targetId, null);
  }, [targetId]);
}

export function useWatchAddedDocuments(editor: Editor, mindId: string): void {
  const checks = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      addedChecksOf(claimChecksToken(current.state), shownClaims(current.state)),
  });
  const running = useChecks((state) => state.running[mindId] !== undefined);
  const asking = useMindCheck((state) => state.asking[mindId] !== undefined);
  useWatchDocumentsSince(mindId, checks, running || asking);
}

/** "“Prices v2” added since these checks · Check again · Close"; none once closed for these. */
export function DocumentsSinceLine({
  targetId,
  closed: source,
  onCheck,
}: {
  targetId: string;
  /** Where closing it is kept: a Note's document, or a file's check. */
  closed: Y.Doc | string;
  onCheck(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const byCheck = useAddedDocuments((state) => state.byMind[targetId]);
  const documents = useAppStore((state) => state.documents);
  const closed = useClosedAdded(source);
  const since = useMemo(() => documentsSince(byCheck), [byCheck]);
  const keys = closedKeys(since, documents);
  if (keys.every((key) => closed.has(key))) return null;
  return (
    <ProblemLine
      role="status"
      testId="checks-added"
      className="mind-health-line"
      action={{ label: t("claim.checkAgain"), testId: "checks-added-check", onClick: onCheck }}
      also={{
        label: t("checks.close"),
        testId: "checks-added-close",
        onClick: () => closeAdded(source, keys),
      }}
    >
      {sinceWords(since, documents, t, language)}
    </ProblemLine>
  );
}

export function AddedDocumentsLine({ doc, mindId }: { doc: Y.Doc; mindId: string }) {
  const running = useChecks((state) => state.running[mindId] !== undefined);
  const asking = useMindCheck((state) => state.asking[mindId] !== undefined);
  if (running || asking) return null;
  return (
    <DocumentsSinceLine
      targetId={mindId}
      closed={doc}
      onCheck={() => void startMindCheck(mindId, "added")}
    />
  );
}
