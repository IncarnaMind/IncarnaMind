import { useEffect, useRef } from "react";
import type { AgentPairing } from "../../../core/api";
import { useT } from "../i18n";
import { ChevronDownLineIcon } from "./icons";
import { MetaLine } from "./MetaLine";
import { LineAction, type ProblemAction } from "./ProblemLine";
import { menuClass, menuItemClass, menuRuleClass } from "./ui";
import { usePopoverMenu } from "./usePopoverMenu";

/**
 * The User's own AI where IncarnaMind has no model (#3373): "Ask {agent}…", for the agent
 * connected or used last, with the others behind its ⌄, and, where asked for, setting up a model
 * after it.
 */
export function AskAgentLine({
  agents,
  label,
  onAsk,
  onContinue,
  before,
  setUp,
  testId,
  className = "",
  focusAsk = false,
}: {
  /** The one connected or used last first. */
  agents: readonly AgentPairing[];
  label(agent: string): string;
  onAsk(agent: AgentPairing): void;
  /** The same ask, for the chat the User has open in the first agent's app (#3588). */
  onContinue?(agent: AgentPairing): void;
  /** Primary action before asking again, such as Sign in when the agent is signed out (#3815). */
  before?: ProblemAction;
  /** Setting up a model after it; none where the User's own AI is already the way. */
  setUp?: ProblemAction;
  testId: string;
  className?: string;
  /** Its Ask takes the focus as it shows: the line Enter brought, in place of the setup card. */
  focusAsk?: boolean;
}) {
  const ask = useRef<HTMLButtonElement>(null);
  const [first, ...others] = agents;
  useEffect(() => {
    if (focusAsk) ask.current?.focus();
  }, [focusAsk]);
  if (!first) return null;
  return (
    <div
      role="status"
      data-testid={testId}
      className={`font-sans text-ui leading-5 break-words text-ink-meta ${className}`}
    >
      <MetaLine
        as="div"
        parts={[
          before && <LineAction key="before" action={before} />,
          <span key="ask" className="inline-flex items-center gap-0.5">
            <LineAction
              ref={ask}
              action={{
                label: label(first.name),
                testId: `${testId}-ask`,
                onClick: () => onAsk(first),
              }}
            />
            {(others.length > 0 || onContinue) && (
              <OtherAgents
                agents={others}
                label={label}
                onAsk={onAsk}
                {...(onContinue && { onContinue: () => onContinue(first) })}
                testId={testId}
              />
            )}
          </span>,
          setUp && <LineAction key="set-up" action={setUp} />,
        ]}
      />
    </div>
  );
}

/** The other agents behind a ⌄, one step away: a small menu, never a dialog. */
export function OtherAgents({
  agents,
  label,
  onAsk,
  onContinue,
  testId,
  className = "text-accent hover:bg-hover",
}: {
  agents: readonly AgentPairing[];
  label(agent: string, pairing: AgentPairing): string;
  onAsk(agent: AgentPairing): void;
  /**
   * Continue in the open chat (#3588), first: the ask the button beside makes, for the chat the
   * User has open in that agent's app.
   */
  onContinue?(): void;
  testId: string;
  className?: string;
}) {
  const t = useT();
  const menu = usePopoverMenu({ focus: "first" });
  const name = t(onContinue ? "agents.ask.more" : "agents.ask.others");
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid={`${testId}-others`}
        aria-label={name}
        title={name}
        className={`inline-flex items-center rounded-sm px-0.5 ${className}`}
      >
        <ChevronDownLineIcon />
      </button>
      <div {...menu.menuProps} role="menu" aria-label={name} className={menuClass}>
        {menu.open && onContinue && (
          <>
            <button
              type="button"
              role="menuitem"
              data-testid={`${testId}-continue`}
              className={`${menuItemClass} pl-2`}
              onClick={() => {
                menu.close();
                onContinue();
              }}
            >
              {t("agents.ask.continue")}
            </button>
            {agents.length > 0 && <div className={menuRuleClass} />}
          </>
        )}
        {menu.open &&
          agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="menuitem"
              data-testid={`${testId}-other`}
              className={`${menuItemClass} pl-2`}
              onClick={() => {
                menu.close();
                onAsk(agent);
              }}
            >
              {label(agent.name, agent)}
            </button>
          ))}
      </div>
    </>
  );
}
