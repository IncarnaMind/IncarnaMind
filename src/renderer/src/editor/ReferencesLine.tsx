import { useState } from "react";
import type { ReferenceCheckReason } from "../../../core/api";
import { formatDateTime } from "../../../shared/dates";
import { ProblemLine } from "../components/ProblemLine";
import { buttonStyle } from "../components/ui";
import { useLanguage, useT } from "../i18n";
import { turnOffLocalMode } from "../localMode";
import { checkReferences, stopReferenceCheck, useReferenceChecks } from "../referenceChecks";
import { useAppStore } from "../store";
import {
  type ListedCheck,
  NEEDS_A_LOOK,
  ReferenceCheckList,
  SERVICE_NAMES,
} from "./ReferenceCheckList";

/** A part of the line with the dot before it, so a wrapped line never ends on a dot. */
const AFTER_DOT = "inline-flex items-center gap-2";

/** Why a check stopped before asking about the rest: offline, or asked to slow down. */
const STOPPED: ReadonlySet<ReferenceCheckReason | null> = new Set(["unreachable", "rate-limited"]);

/**
 * The line in a file's check card when the file has a reference list (`count` entries a service
 * can look up): what looking its references up sends, by the button that does it, so clicking it
 * is the consent (ADR-0022); how far a check is, with Stop; then what it found, its references
 * listed below (ReferenceCheckList), each going to its place in the file (`onShow`), or, offline or
 * slowed down, one problem with Try again. In local mode it says why it can't run, with the way out.
 * Lines the model gave no answer about that may be entries and aren't sent, `withheld`, are said
 * under it (#4382); while the file's Check runs, `waiting`, the model hasn't answered yet, so it
 * offers nothing.
 */
export function ReferencesLine({
  mindId,
  count,
  withheld,
  waiting,
  onShow,
}: {
  /** The check's target, whose reference list is looked up. */
  mindId: string;
  count: number;
  withheld: number;
  waiting: boolean;
  onShow(reference: ListedCheck): void;
}) {
  const t = useT();
  const language = useLanguage();
  const state = useReferenceChecks((current) => current.byMind[mindId]);
  const localOnly = useAppStore((current) => current.embedding?.localOnly ?? false);
  const [shown, setShown] = useState<boolean | null>(null);
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  if (waiting && state?.kind !== "checking") return null;
  const notSent = withheld > 0 && (
    <p data-testid="references-withheld" className="check-card-note">
      {t(withheld === 1 ? "references.withheld.one" : "references.withheld", {
        count: format(withheld),
      })}
    </p>
  );
  if (count === 0 && !state) return notSent || null;
  const dot = (
    <span className="mind-health-dot" aria-hidden="true">
      ·
    </span>
  );

  if (state?.kind === "checking") {
    return (
      <div className="mind-verify" data-testid="references-line">
        <span role="status" data-testid="references-progress" className="tabular-nums">
          {t("references.checking", { done: format(state.done), total: format(state.total) })}
        </span>
        {dot}
        <button
          type="button"
          data-testid="references-stop"
          className="mind-verify-link"
          onClick={() => stopReferenceCheck(mindId)}
        >
          {t("checks.stop")}
        </button>
      </div>
    );
  }

  const looked =
    state?.kind === "checked"
      ? state.references.filter((reference) => !STOPPED.has(reference.reason))
      : [];
  // Offline or slowed down, the entries a service wasn't asked about are one problem, not a row each.
  const stoppedBy =
    state?.kind === "checked"
      ? [
          ...new Map(
            state.references
              .filter((reference) => STOPPED.has(reference.reason) && reference.service)
              .map((reference) => [reference.service, reference] as const),
          ),
        ]
      : [];
  const stopped = stoppedBy.map(([service, { reason, resetsAt }]) => (
    <ProblemLine
      key={service}
      testId="references-stopped"
      className="mind-verify-problem"
      action={{
        label: t("verify.tryAgain"),
        testId: "references-try-again",
        onClick: () => void checkReferences(mindId, count, true),
      }}
    >
      {reason === "rate-limited" && resetsAt
        ? t("references.stopped.rate-limitedUntil", {
            service: service ? SERVICE_NAMES[service] : "",
            time: formatDateTime(resetsAt, language),
          })
        : t(
            reason === "rate-limited"
              ? "references.stopped.rate-limited"
              : "references.stopped.unreachable",
            { service: service ? SERVICE_NAMES[service] : "" },
          )}
    </ProblemLine>
  ));

  if (state?.kind === "checked" && looked.length > 0) {
    const total = state.references.length;
    const parts = (
      [
        ["not-found", "references.notFound"],
        ["not-listed", "references.notListed"],
        ["mismatch", "references.mismatch"],
        ["not-checked", "references.notChecked"],
      ] as const
    ).flatMap(([mark, key]) => {
      const n = looked.filter((reference) => reference.mark === mark).length;
      return n === 0 ? [] : [t(n === 1 ? `${key}.one` : key, { count: format(n) })];
    });
    const open = shown ?? looked.some((reference) => NEEDS_A_LOOK.has(reference.mark));
    return (
      <>
        <div
          className={`mind-verify${open ? " mind-verify--sticky" : ""}`}
          data-testid="references-line"
        >
          <span data-testid="references-done" className="mind-verify-done">
            <span>
              {looked.length < total
                ? t("references.checkedOf", { done: format(looked.length), total: format(total) })
                : t(total === 1 ? "references.checked.one" : "references.checked", {
                    count: format(total),
                  })}
            </span>
            {parts.map((part) => (
              <span key={part} className={AFTER_DOT}>
                {dot}
                <span>{part}</span>
              </span>
            ))}
          </span>
          <span className="mind-verify-actions">
            <button
              type="button"
              data-testid="references-toggle"
              aria-expanded={open}
              className="mind-verify-link"
              onClick={() => setShown(!open)}
            >
              {t(open ? "references.hide" : "references.show")}
            </button>
            <button
              type="button"
              data-testid="references-again"
              className="mind-verify-link"
              onClick={() => void checkReferences(mindId, count, true)}
            >
              {t("claim.checkAgain")}
            </button>
          </span>
        </div>
        {notSent}
        {stopped}
        {open && <ReferenceCheckList references={looked} onShow={onShow} />}
      </>
    );
  }

  if (localOnly) {
    return (
      <ProblemLine
        testId="references-local-mode"
        role="status"
        className="mind-verify-problem"
        action={{
          label: t("references.localMode.turnOff"),
          testId: "references-local-mode-off",
          onClick: () => void turnOffLocalMode(),
        }}
      >
        {t("references.localMode")}
      </ProblemLine>
    );
  }

  return (
    <>
      <div className="mind-verify" data-testid="references-line">
        <span data-testid="references-sends">
          {t(count === 1 ? "references.ask.one" : "references.ask", { count: format(count) })}
        </span>
        <button
          type="button"
          data-testid="references-check"
          className={buttonStyle("secondary", "sm")}
          onClick={() => void checkReferences(mindId, count)}
        >
          {t("references.check")}
        </button>
      </div>
      {notSent}
      {state?.kind === "error" && (
        <ProblemLine
          testId="references-problem"
          className="mind-verify-problem"
          action={{
            label: t("verify.tryAgain"),
            onClick: () => void checkReferences(mindId, count),
          }}
        >
          {t("references.problem", { message: state.message })}
        </ProblemLine>
      )}
      {stopped}
    </>
  );
}
