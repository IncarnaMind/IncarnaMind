import type { AgentPairing } from "../../../core/api";
import { runnerName } from "../askedAgent";
import { useT } from "../i18n";
import { OtherAgents } from "./AskAgentLine";
import { LineAction } from "./ProblemLine";

/** What a press on another of the User's programs says: "Check the rest with Codex", for this check alone. */
export function useCheckWithWords(rest: boolean): (agent: AgentPairing) => string {
  const t = useT();
  return (agent) =>
    t(rest ? "agents.ownCheck.checkRestWith" : "agents.ownCheck.checkWith", {
      agent: runnerName({ agent, background: true }),
    });
}

/** Another of the User's programs to check with in words, the others behind its ⌄ (#4995). */
export function CheckWithOther({
  checkers,
  asked = [],
  rest,
  onPress,
  onContinue,
  testId,
}: {
  checkers: readonly AgentPairing[];
  /** Those asked in their own app, last behind the ⌄. */
  asked?: readonly AgentPairing[];
  /** Some of the item has its result: the press asks about what waits. */
  rest: boolean;
  onPress(agent: AgentPairing): void;
  /** Continue in the open chat of the program whose check failed. */
  onContinue?(): void;
  testId: string;
}) {
  const t = useT();
  const words = useCheckWithWords(rest);
  const [first, ...others] = checkers;
  if (!first) return null;
  const behind = [...others, ...asked];
  return (
    <span className="inline-flex items-center gap-0.5">
      <LineAction
        action={{ label: words(first), testId: `${testId}-with`, onClick: () => onPress(first) }}
      />
      {(behind.length > 0 || onContinue) && (
        <OtherAgents
          agents={behind}
          label={(name, agent) =>
            asked.includes(agent) ? t("agents.ask.action", { agent: name }) : words(agent)
          }
          onAsk={onPress}
          {...(onContinue && { onContinue })}
          testId={testId}
        />
      )}
    </span>
  );
}
