import type { MouseEvent, ReactNode, Ref } from "react";
import { ExclamationIcon } from "./icons";
import { actionParts, MetaLine } from "./MetaLine";

/**
 * The amber "!" that leads the words of an error (DESIGN.md, Colors: Red,
 * sparingly). Left alone it sits in the text, before its first word; pass a
 * `className` to place it as a flex item instead.
 */
export function ProblemMark({ className = "mr-1.5 inline align-[-2px]" }: { className?: string }) {
  return (
    <ExclamationIcon
      viewBox="10 4 4 17"
      className={`h-3 w-auto shrink-0 text-warning ${className}`}
    />
  );
}

export const AttentionDot = () => (
  <span
    aria-hidden="true"
    className="mr-2 inline-block size-1.5 rounded-full bg-attention align-[2px]"
  />
);

/** The one action a problem offers. */
export interface ProblemAction {
  label: string;
  /** What a screen reader says, where the label alone doesn't name what it acts on ("Change"). */
  ariaLabel?: string;
  /** More on hover, such as where the action sends something. */
  title?: string;
  onClick(event: MouseEvent<HTMLButtonElement>): void;
  testId?: string;
  /** Not while it is already running. */
  disabled?: boolean;
}

export function LineAction({
  action,
  ref,
}: {
  action: ProblemAction;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={action.ariaLabel}
      title={action.title}
      data-testid={action.testId}
      disabled={action.disabled}
      onClick={action.onClick}
      className="rounded-sm text-accent underline-offset-2 hover:underline disabled:opacity-50 disabled:hover:no-underline"
    >
      {action.label}
    </button>
  );
}

/**
 * A problem, or the result of something the User did, where it happened: one
 * line in the meta tone with at most one action, "Couldn't save: the folder
 * is read-only · Choose another" (DESIGN.md, Problems). Never a modal, and
 * never a toast that goes away by itself: it stays until the cause is gone.
 *
 * `alert` is read out at once, for something that went wrong; `status` waits
 * for a pause, for a result such as "Saved … · Show in Finder".
 */
export function ProblemLine({
  children,
  before,
  action,
  also,
  other,
  details = [],
  disclosure,
  role = "alert",
  testId,
  title,
  serviceSaid,
  className = "",
}: {
  children: ReactNode;
  /** What has to be done first for the action to help, as signing in is before trying again. */
  before?: ProblemAction | undefined;
  action?: ProblemAction | undefined;
  /** A second choice, after the first, where the problem has two ways out (local mode refusing a Question). */
  also?: ProblemAction | undefined;
  /** Another way on with a menu of its own, between the action and `also` (#4995). */
  other?: ReactNode;
  /** More parts of the line between its words and its actions, such as a run's estimate. */
  details?: readonly string[];
  /** Details the User opens: their toggle after the actions, their panel under the line. */
  disclosure?: { toggle?: ReactNode; panel: ReactNode } | undefined;
  role?: "alert" | "status";
  testId?: string;
  /** More to read on hover, such as the provider's own words. */
  title?: string | undefined;
  /** The service's own refusal words on hover for an unknown refusal, marked for language checks. */
  serviceSaid?: string | undefined;
  className?: string;
}) {
  const button = (each: ProblemAction | undefined) =>
    each !== undefined && each.label !== "" && <LineAction key={each.label} action={each} />;
  const buttons = [button(before), button(action), other, button(also)];
  return (
    <div
      role={role}
      data-testid={testId}
      title={serviceSaid ?? title}
      data-service-said={serviceSaid ? "true" : undefined}
      className={`font-sans text-ui leading-5 break-words text-ink-meta ${className}`}
    >
      <MetaLine
        as="div"
        parts={[children, ...details, ...actionParts(buttons), disclosure?.toggle]}
      />
      {disclosure?.panel}
    </div>
  );
}
