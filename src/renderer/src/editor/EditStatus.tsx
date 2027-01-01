import { REFUSAL_WORDS } from "../../../shared/changeRefusals";
import { ProblemLine } from "../components/ProblemLine";
import { readinessAction, readinessAlso } from "../components/providers/ChatReadinessNotice";
import { readinessKey, serviceName } from "../components/providers/shared";
import { dismissEditProblem, type EditProblem } from "../editWithAi";
import { providerErrorText, serviceSaidText } from "../errors";
import { useLanguage, useT } from "../i18n";
import { turnOffLocalMode } from "../localMode";
import { localModelSavedNow } from "../savedProviders";
import { useAppStore } from "../store";

/** What an Edit with AI problem's line says and offers. */
export interface EditProblemParts {
  text: string;
  /** The one thing that helps: Try again, a model, or the way to set one up. */
  action?: { label: string; run(): void };
  /** A second way out, beside the action (a sign-in route's other way back). */
  also?: { label: string; run(): void };
  /** The service's own words on hover when the refusal has no named reason. */
  serviceSaid?: string;
  role: "alert" | "status";
}

/**
 * The words and actions of the one line for why an Edit with AI gave no
 * changes, for either place it shows: the composer or the selection menu, and
 * the page's line under the text (`useMenuEditLine`). One copy, so the two
 * cannot drift apart. `onRetry` is told as Try again asks for the edit again.
 */
export function editProblemParts(
  problem: EditProblem,
  t: ReturnType<typeof useT>,
  language: ReturnType<typeof useLanguage>,
  openSettings: ReturnType<typeof useAppStore.getState>["openSettings"],
  mindId: string,
  onRetry?: () => void,
): EditProblemParts {
  switch (problem.kind) {
    case "kept-inside":
      return {
        text: problem.detail
          ? t("claim.reason.kept-inside", { detail: problem.detail })
          : t("checkRecord.keptInsideUnnamed"),
        role: "alert",
      };
    case "not-ready": {
      const { readiness } = problem;
      const service = "provider" in readiness ? serviceName(readiness.provider, t, language) : "";
      const way = readinessAction(readiness, t, openSettings, t("question.setUp"), () =>
        dismissEditProblem(mindId),
      );
      const other = readinessAlso(readiness, t, openSettings, () => dismissEditProblem(mindId));
      return {
        text: t(readinessKey(readiness), { service }).replace(/[.。]$/, ""),
        action: { label: way.label, run: way.onClick },
        ...(other ? { also: { label: other.label, run: other.onClick } } : {}),
        role: "alert",
      };
    }
    case "part-changed":
      return { text: t("edit.problem.part-changed"), role: "alert" };
    case "block-too-long":
      // A Block can't be split: the app's own limit says to split the paragraph, and a model's
      // window says which model to change. No model helps the first (#2348).
      return problem.cause === "cap"
        ? { text: t("edit.problem.block-too-long.cap"), role: "alert" }
        : {
            text: t("edit.problem.block-too-long", {
              model: problem.model ?? t("answer.error.thisModel"),
            }),
            action: {
              label: t("edit.problem.chooseAnotherModel"),
              run: () => {
                dismissEditProblem(mindId);
                openSettings("ai", "model");
              },
            },
            role: "alert",
          };
    case "local-mode":
      return {
        text: t("edit.problem.local-mode"),
        action: {
          label: t("localMode.turnOff"),
          run: () => {
            dismissEditProblem(mindId);
            void turnOffLocalMode().catch((error: unknown) =>
              useAppStore.getState().reportError(error),
            );
          },
        },
        ...(localModelSavedNow() && {
          also: {
            label: t("edit.problem.chooseAnotherModel"),
            run: () => {
              dismissEditProblem(mindId);
              openSettings("ai", "chat-model");
            },
          },
        }),
        role: "alert",
      };
    case "failed": {
      const serviceSaid =
        problem.error.kind === "unknown" && !problem.error.wording
          ? serviceSaidText(problem.error.message, t)
          : undefined;
      return {
        text: t("edit.problem.failed", { message: providerErrorText(problem.error, t) }),
        ...(serviceSaid && { serviceSaid }),
        action: {
          label: t("edit.problem.retry"),
          run: () => {
            dismissEditProblem(mindId);
            onRetry?.();
            problem.retry();
          },
        },
        role: "alert",
      };
    }
    case "consent-revoked":
      return { text: providerErrorText(problem.error, t), role: "alert" };
    case "unchanged":
      return {
        text: problem.said
          ? t("edit.problem.unchanged.said", { said: problem.said })
          : t("edit.problem.unchanged"),
        role: "status",
      };
    case "not-placed":
    case "misnamed":
    case "typed-tag":
    case "missing-number":
    case "no-table":
    case "unplaced":
      return { text: t(REFUSAL_WORDS[problem.kind].editor), role: "alert" };
    default:
      return {
        text: t(`edit.problem.${problem.kind}`),
        role: "alert",
      };
  }
}

/**
 * The one line for why an Edit with AI gave no changes, with the one thing
 * that helps. `onRetry` is told as Try again asks for the edit again.
 */
export function EditProblemLine({
  mindId,
  problem,
  className = "composer-problem",
  onRetry,
}: {
  mindId: string;
  problem: EditProblem;
  className?: string;
  onRetry?(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const openSettings = useAppStore((state) => state.openSettings);
  const parts = editProblemParts(problem, t, language, openSettings, mindId, onRetry);
  const close = {
    label: t("edit.close"),
    testId: "edit-problem-close",
    onClick: () => dismissEditProblem(mindId),
  };
  const action = parts.action
    ? { label: parts.action.label, onClick: () => parts.action?.run() }
    : close;
  const also = parts.also && { label: parts.also.label, onClick: () => parts.also?.run() };
  return (
    <ProblemLine
      role={parts.role}
      testId="edit-problem"
      className={className}
      serviceSaid={parts.serviceSaid}
      action={action}
      {...(also ? { also } : {})}
    >
      {parts.text}
    </ProblemLine>
  );
}
