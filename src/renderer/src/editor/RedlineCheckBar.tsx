import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import {
  observeRedline,
  type RedlineChangeCheck,
  type RedlineCheckState,
  redlineChecksOf,
  redlineOf,
  type WordRedlineInfo,
} from "../../../shared/redline";
import { CircleCheckIcon } from "../components/icons";
import { ProblemLine } from "../components/ProblemLine";
import { buttonStyle } from "../components/ui";
import { core } from "../core";
import { openDocumentBeside } from "../documentBeside";
import { useT } from "../i18n";
import { useNotices } from "../notices";

interface RedlineProblemStore {
  problems: Readonly<Record<string, string | null>>;
  setProblem(mindId: string, text: string | null): void;
}

const useRedlineProblems = create<RedlineProblemStore>((set) => ({
  problems: {},
  setProblem: (mindId, text) =>
    set((state) => ({ problems: { ...state.problems, [mindId]: text } })),
}));

export function useRedline(doc: Y.Doc | null): {
  info: WordRedlineInfo | null;
  checks: RedlineCheckState;
} {
  const read = () => ({
    info: doc ? redlineOf(doc) : null,
    checks: doc ? redlineChecksOf(doc) : { checking: null, checked: false, results: {} },
  });
  const [state, setState] = useState(read);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` only depends on `doc`.
  useEffect(() => {
    setState(read());
    if (!doc) return undefined;
    return observeRedline(doc, () => setState(read()));
  }, [doc]);
  return state;
}

/** Runs "Check the changes" on a redline Note via one batched core Check. */
export async function startRedlineCheck(mindId: string, t: ReturnType<typeof useT>): Promise<void> {
  useRedlineProblems.getState().setProblem(mindId, null);
  const requestId = `redline-check:${crypto.randomUUID()}`;
  try {
    const result = await core.checkRedlineChanges({ requestId, mindId });
    if (result.kind === "no-documents") {
      useRedlineProblems.getState().setProblem(mindId, t("redline.noDocuments"));
    } else if (result.kind === "nothing") {
      useRedlineProblems.getState().setProblem(mindId, t("redline.nothingToCheck"));
    } else if (result.kind === "local-mode") {
      useRedlineProblems.getState().setProblem(mindId, t("error.check.localMode"));
    } else if (result.kind === "not-ready") {
      useRedlineProblems.getState().setProblem(mindId, t("redline.notChecked"));
    }
  } catch (error) {
    useNotices.getState().showError(error);
  }
}

export function RedlineCheckBar({ mindId, checks }: { mindId: string; checks: RedlineCheckState }) {
  const t = useT();
  const problem = useRedlineProblems((state) => state.problems[mindId] ?? null);
  const values = Object.values(checks.results);
  const contradicted = values.filter((each) => each.verdict === "contradicted").length;
  const unsupported = values.filter((each) => each.verdict === "unsupported").length;

  return (
    <div className="review-pane-check-wrap">
      <div className="review-pane-check" data-testid="redline-check-bar">
        {checks.checking ? (
          <>
            <span className="review-pane-live" aria-hidden="true" />
            <span data-testid="redline-check-progress">
              {t("redline.checking", {
                done: checks.checking.done,
                total: checks.checking.total,
              })}
            </span>
            <button
              type="button"
              data-testid="redline-check-stop"
              onClick={() => void core.cancelCheck(checks.checking?.requestId ?? "")}
              className="review-pane-link ml-auto"
            >
              {t("redline.stop")}
            </button>
          </>
        ) : checks.checked ? (
          <>
            <span data-testid="redline-check-done">{t("redline.checked")}</span>
            {contradicted > 0 && (
              <span className="review-verdict-count" data-testid="redline-count-contradicted">
                <span className="review-verdict-glyph review-verdict--contradicted">≠</span>
                {contradicted}
              </span>
            )}
            {unsupported > 0 && (
              <span className="review-verdict-count" data-testid="redline-count-unsupported">
                <span className="review-verdict-glyph review-verdict--unsupported">!</span>
                {unsupported}
              </span>
            )}
            {contradicted === 0 && unsupported === 0 && (
              <span className="review-verdict-glyph review-verdict--supported">✓</span>
            )}
            <button
              type="button"
              data-testid="redline-check-again"
              onClick={() => void startRedlineCheck(mindId, t)}
              className="review-pane-link ml-auto"
            >
              {t("redline.checkAgain")}
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="redline-check-button"
            onClick={() => void startRedlineCheck(mindId, t)}
            className={buttonStyle("secondary", "sm")}
          >
            <CircleCheckIcon />
            {t("redline.check")}
          </button>
        )}
      </div>
      {problem && (
        <ProblemLine testId="redline-check-problem" className="mx-2 mb-2">
          {problem}
        </ProblemLine>
      )}
    </div>
  );
}

const GLYPH: Record<RedlineChangeCheck["verdict"], string> = {
  contradicted: "≠",
  unsupported: "!",
  supported: "✓",
  "not-checked": "?",
};

export function RedlineVerdictGlyph({ check }: { check: RedlineChangeCheck }) {
  return (
    <span
      data-testid="redline-verdict-glyph"
      data-verdict={check.verdict}
      className={`review-verdict-glyph review-verdict--${check.verdict}`}
    >
      {GLYPH[check.verdict]}
    </span>
  );
}

export function RedlineCardWhy({ check }: { check: RedlineChangeCheck }) {
  const t = useT();
  const docName = check.evidence?.documentName ?? null;
  const line =
    check.verdict === "contradicted"
      ? check.says ||
        (docName ? t("redline.contradictedBy", { name: docName }) : t("redline.notChecked"))
      : check.verdict === "unsupported"
        ? check.says || t("redline.unsupported")
        : check.verdict === "supported"
          ? docName
            ? t("redline.supportedBy", { name: docName })
            : check.says
          : check.says || t("redline.notChecked");

  if (!line && !check.evidence) return null;

  const showSourceTag =
    check.verdict === "contradicted" &&
    docName !== null &&
    line !== null &&
    !line.includes(docName);

  return (
    <div className="review-card-why" data-testid="redline-card-why" data-verdict={check.verdict}>
      <RedlineVerdictGlyph check={check} />
      <span className="min-w-0 flex-1">
        {line}
        {showSourceTag && (
          <span className="review-card-why-doc">
            {" — "}
            {t("redline.contradictedBy", { name: docName })}
          </span>
        )}
        {check.evidence?.documentId && (
          <>
            {" "}
            <button
              type="button"
              data-testid="redline-open-evidence"
              onClick={() => {
                const ev = check.evidence;
                if (!ev?.documentId) return;
                openDocumentBeside(ev.documentId, {
                  ...(ev.pageFrom !== null && { pageFrom: ev.pageFrom }),
                  ...(ev.pageTo !== null && { pageTo: ev.pageTo }),
                  ...(typeof ev.quote === "string" && ev.quote !== "" && { quote: ev.quote }),
                  ...(typeof ev.contentHash === "string" &&
                    ev.contentHash !== "" && { contentHash: ev.contentHash }),
                });
              }}
              className="review-pane-link"
            >
              {t("redline.openEvidence")}
            </button>
          </>
        )}
      </span>
    </div>
  );
}
