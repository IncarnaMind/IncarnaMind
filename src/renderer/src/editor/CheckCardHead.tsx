import type { Editor } from "@tiptap/core";
import { type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import type * as Y from "yjs";
import { isSearchable } from "../../../shared/documentStatus";
import { hasSearchScope, mindSearchScope } from "../../../shared/searchScope";
import { useConnectedAgentsRead } from "../askYourAi";
import { useLanguage, useT } from "../i18n";
import { useMindScope } from "../keptScope";
import { noModelSetUp } from "../noModelSetUp";
import {
  useCheckReach,
  useFolderHoldsDocuments,
  useScopeDocumentCount,
  useScopeName,
} from "../scopeDocuments";
import { allExamples, exampleMindIds, isExampleDocument, useAppStore } from "../store";
import { Counted } from "./Counted";
import { type CardStage, cardHeadWords } from "./checkCardStage";
import { type ShownClaim, shownClaims } from "./claimChecks";
import { CardHeadMark } from "./HealthCardBody";
import type { CheckRow } from "./healthCounts";

/**
 * The Checks card's first lines (#3840): where the Note's check stands, said once — Not checked
 * yet with what the check would read and against what; Checking with how far, and a bar that moves
 * only with that count; Check done or All supported with when. Nothing below repeats it. The line
 * that counts the sentences stands for their row, so it is that row's Next too (#2313).
 */
export function CheckCardHead({
  stage,
  doc,
  mindId,
  checkedBy,
  onNext,
}: {
  stage: CardStage | null;
  doc: Y.Doc;
  mindId: string;
  /** The AI whose reach bounded the Note's landed checks (`checkedWithinReach`). */
  checkedBy: string | null;
  /** Goes to the next sentence of the row the line stands for. */
  onNext: (row: CheckRow) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const top = useRef<HTMLDivElement>(null);
  const kind = stage?.kind ?? null;
  const toCheck = stage?.kind === "not-checked" && !stage.inRow;
  const against = useCheckedAgainst(doc, mindId, toCheck || kind === "clean", toCheck);
  // A run that ends with the card open says its end at the top, which the held body may have
  // scrolled away from while results landed.
  useLayoutEffect(() => {
    if (kind === "done" || kind === "clean")
      top.current?.closest(".check-card-body")?.scrollTo({ top: 0 });
  }, [kind]);
  if (stage === null) return null;
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  const { words, aside } = cardHeadWords(stage, t, language);
  const line = lineOf(stage, against, checkedBy, t, format);
  const changed =
    stage.kind === "partly-checked" && stage.edited > 0 && stage.edited < stage.sentences
      ? t(stage.edited === 1 ? "checks.head.changed.one" : "checks.head.changed", {
          count: format(stage.edited),
        })
      : null;
  return (
    <div ref={top} className="check-card-top" data-testid="check-card-top">
      <div className="check-card-head" data-testid="check-card-head" data-stage={stage.kind}>
        <span className="check-card-head-mark" aria-hidden="true">
          <CardHeadMark stage={stage} />
        </span>
        <span className="check-card-head-words">{words}</span>
        {aside !== null && (
          <span className="check-card-head-aside" data-testid="check-card-head-aside">
            {aside}
          </span>
        )}
      </div>
      {changed !== null && (
        <p data-testid="check-card-changed" className="check-card-note">
          {changed}
        </p>
      )}
      {stage.kind === "checking" && stage.total > 0 && (
        <div className="check-card-bar" aria-hidden="true">
          <span style={{ width: `${(Math.min(stage.done, stage.total) / stage.total) * 100}%` }} />
        </div>
      )}
      {line && (
        <div
          className="check-card-line"
          data-testid="check-card-line"
          aria-busy={line.row === "toCheck" && against.documents === null ? true : undefined}
        >
          <button
            type="button"
            data-testid={`health-${line.row}`}
            data-count={line.count}
            className="check-row check-row--line"
            aria-label={t("health.next", { part: line.words })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onNext(line.row)}
          >
            <span className="check-row-text">{line.shown}</span>
            <span className="check-row-next" aria-hidden="true">
              {t("badge.next")}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The line under the head: the sentences not checked yet before the Note's first whole check, and
 * what they would be checked against; once all are supported, how many and against what.
 */
function lineOf(
  stage: CardStage,
  against: CheckedAgainst,
  checkedBy: string | null,
  t: ReturnType<typeof useT>,
  format: (value: number) => string,
): { row: CheckRow; count: number; words: string; shown: ReactNode } | null {
  if (stage.kind === "not-checked" && !stage.inRow) {
    const sentences = t(
      stage.sentences === 1 ? "checks.head.sentences.one" : "checks.head.sentences",
      { count: format(stage.sentences) },
    );
    const scope = againstWords(against, t, format);
    return {
      row: "toCheck",
      count: stage.sentences,
      words: `${sentences} · ${scope}`,
      shown: (
        <>
          <Counted text={sentences} count={format(stage.sentences)} />
          <span className="mind-health-sep" aria-hidden="true">
            {" · "}
          </span>
          {scope}
        </>
      ),
    };
  }
  if (stage.kind === "partly-checked" && stage.edited > 0 && stage.edited === stage.sentences) {
    const changed = t(stage.edited === 1 ? "checks.head.changed.one" : "checks.head.changed", {
      count: format(stage.edited),
    });
    return {
      row: "toCheck",
      count: stage.edited,
      words: changed,
      shown: <Counted text={changed} count={format(stage.edited)} />,
    };
  }
  if (stage.kind !== "clean") return null;
  const checked = checkedWords(stage.sentences, against.scope, checkedBy, t, format);
  return {
    row: "supported",
    count: stage.sentences,
    words: checked,
    shown: <Counted text={checked} count={format(stage.sentences)} />,
  };
}

/**
 * What the Note's check reads against: its Search scope by name, or every Document, and how many
 * Documents that is; `reach`: with no scope, the AI that runs it when it may search fewer.
 */
interface CheckedAgainst {
  scope: string | null;
  documents: number | null;
  reach: { agent: string; documents: number } | null;
}

/**
 * The Search scope the Note's check reads, as the composer's chips name it; counted only while
 * `shown`. What the AI that runs it may read now is asked only for the next check (`toCheck`).
 */
function useCheckedAgainst(
  doc: Y.Doc,
  mindId: string,
  shown: boolean,
  toCheck: boolean,
): CheckedAgainst {
  const t = useT();
  const chosen = useMindScope(doc);
  const folderId = useAppStore(
    (state) => state.minds.find((each) => each.id === mindId)?.folderId ?? null,
  );
  const folderHolds = useFolderHoldsDocuments(folderId);
  const scope = useMemo(
    () => mindSearchScope(chosen, folderId, folderHolds),
    [chosen, folderId, folderHolds],
  );
  const named = useScopeName(hasSearchScope(scope) ? scope : null);
  const documents = useScopeDocumentCount(shown && hasSearchScope(scope) ? scope : null, {
    everyDocument: shown,
  });
  const reach = useCheckReach(mindId, toCheck && !hasSearchScope(scope));
  const agents = useConnectedAgentsRead(mindId);
  // With no AI yet, the example's own files are no sources for the User's text: an AI isn't lent them.
  const examples = useAppStore((state) => {
    if (agents?.length !== 0 || !noModelSetUp(state.chatReadiness)) return 0;
    if (exampleMindIds(state).includes(mindId)) return 0;
    const made = allExamples(state);
    return state.documents.filter(
      (each) => isSearchable(each.status) && isExampleDocument(each, made),
    ).length;
  });
  return {
    scope: named
      ? named.more > 0
        ? t("steps.scope.more", { scope: named.name, count: named.more, total: named.more + 1 })
        : named.name
      : null,
    documents:
      documents === null || hasSearchScope(scope) ? documents : Math.max(0, documents - examples),
    reach,
  };
}

function againstWords(
  { scope, documents, reach }: CheckedAgainst,
  t: ReturnType<typeof useT>,
  format: (value: number) => string,
): string {
  const count = documents === null ? "" : format(documents);
  if (scope === null && reach?.documents === 0) return t("checks.head.against.all.none");
  if (scope === null && reach !== null) {
    const key =
      reach.documents === 1 ? "checks.head.against.reach.one" : "checks.head.against.reach";
    return t(key, { agent: reach.agent, count: format(reach.documents) });
  }
  if (scope === null) {
    if (documents === null) return t("checks.head.against.all.uncounted");
    if (documents === 0) return t("checks.head.against.all.none");
    return t(documents === 1 ? "checks.head.against.all.one" : "checks.head.against.all", {
      count,
    });
  }
  if (documents === null) return t("checks.head.against.uncounted", { scope });
  if (documents === 0) return t("checks.head.against.none", { scope });
  return t(documents === 1 ? "checks.head.against.one" : "checks.head.against", { scope, count });
}

function checkedWords(
  sentences: number,
  scope: string | null,
  checkedBy: string | null,
  t: ReturnType<typeof useT>,
  format: (value: number) => string,
): string {
  const count = format(sentences);
  if (scope === null && checkedBy !== null) {
    const key = sentences === 1 ? "checks.head.checked.reach.one" : "checks.head.checked.reach";
    return t(key, { agent: checkedBy, count });
  }
  if (scope === null)
    return t(sentences === 1 ? "checks.head.checked.all.one" : "checks.head.checked.all", {
      count,
    });
  return t(sentences === 1 ? "checks.head.checked.one" : "checks.head.checked", { scope, count });
}

/**
 * The AI whose reach bounded the landed checks of a Note in no Folder and with no Search scope
 * (#4292), as the marks keep it: a finished check is told by what it searched, never by what that
 * AI may read now. Null when they searched every Document.
 */
export const checkedWithinReach = (claims: readonly ShownClaim[]): string | null =>
  claims.find(({ check: { scope } }) => scope.searched && !scope.chosen && scope.folderId === null)
    ?.check.agent ?? null;

export const checkedByOf = ({ editor }: { editor: Editor }): string | null =>
  checkedWithinReach(shownClaims(editor.state));
