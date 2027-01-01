import type { AgentPairing, OwnAiCheckProblem } from "../../../core/api";
import { useAgentPairings } from "../agentNote";
import { forgetAsked, useAskedAgent } from "../askedAgent";
import { askAgent, useConnectedAgentsRead, useNoteAgents, useReadAgentsToAsk } from "../askYourAi";
import { useChecks } from "../checks";
import { OtherAgents } from "../components/AskAgentLine";
import { CheckWithOther, useCheckWithWords } from "../components/CheckWithOther";
import { MetaLine } from "../components/MetaLine";
import { NoteCantReadLine } from "../components/noteAsk/NoteCantReadLine";
import { LineAction } from "../components/ProblemLine";
import { countItAction } from "../countIt";
import { useFixFirst } from "../fixFirst";
import { useT } from "../i18n";
import { checkInBackground } from "../itemCheck";
import { noModelSetUp } from "../noModelSetUp";
import { useOtherCheckers } from "../otherCheckers";
import { useNoteAskShown } from "../ownAiInNote";
import { anotherCanCheck, mendedElsewhere } from "../ownCheckWords";
import { useAppStore } from "../store";
import { CheckNotReady } from "./CheckNotReady";

/** A run that ended for one of these goes again as it is: "Try again", not "Check again". */
const TRIES_AGAIN: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "refused",
  "evidence-unkept",
  "partly-checked",
  "changed",
  "timeout",
  "no-new-results",
  "bad-config",
  "settings-invalid",
  "settings-unreadable",
  "unreachable",
  "offline",
  "safety",
]);

/** A run stopped for what it showed or on an unverified check version opens the check in the agent's app, as its line says (#3639, #4049). */
const BY_LINK: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "outside",
  "unreadable",
  "check-unsupported",
  "managed-settings",
]);

/**
 * The Note's card while the User's own AI is asked to check it (#3587): what became of the request,
 * in the words the badge says, then Ask again, Continue in the open chat and the other AIs behind
 * its ⌄; another program in words where this one can't go on by itself (#4995). The User's own AI
 * is the way the card checks, so it offers no model to set up (#3756).
 */
export function AskedCheckLine({
  mindId,
  waiting = null,
}: {
  mindId: string;
  /** What the Note's next check asks about: what the last one left, or all of it again; null before any. */
  waiting?: "rest" | "none" | null;
}) {
  const t = useT();
  const readiness = useAppStore((state) => state.chatReadiness);
  const asked = useAskedAgent({ kind: "check", mindId });
  useReadAgentsToAsk(mindId);
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(mindId);
  const noteAgents = useNoteAgents(mindId);
  const connected = useConnectedAgentsRead(null);
  const pairings = useAgentPairings();
  const inNote = useNoteAskShown(mindId);
  const saidAbove = useChecks((state) => state.problems[mindId]?.kind === "not-ready");
  const running = asked?.asked.background === true && asked.asked.state === "working";
  const checkers = useOtherCheckers(
    { kind: "note", mindId },
    asked && !running ? asked.asked.agent.client : null,
  );
  const rest = waiting === "rest";
  const checkWith = useCheckWithWords(rest);
  const failed =
    asked?.asked.background === true && asked.asked.state === "failed" ? asked.asked : null;
  const fixFirst = useFixFirst(
    failed?.problem?.problem,
    failed?.agent.client,
    "checks-asked",
    failed?.at,
  );
  if (!asked || !noModelSetUp(readiness)) return null;
  const { agent, background, state } = asked.asked;
  // While it runs in the background, the one thing to do is stop it (#3606): the Note's button says
  // it is checking, with its Stop beside it (#3840), so the words here are only for a screen reader
  // (#3756), until nothing comes from its program.
  if (running) {
    return (
      <>
        <span
          role="status"
          data-testid="checks-asked"
          data-state={state}
          className="sr-only top-0 left-0"
        >
          {asked.words}
        </span>
        {asked.silent && (
          <p role="status" data-testid="checks-asked-silent" className="mind-health-line">
            {asked.silent}
          </p>
        )}
      </>
    );
  }
  const problem = state === "failed" ? asked.asked.problem?.problem : undefined;
  const byLink = background === true && problem !== undefined && BY_LINK.has(problem);
  const note = { kind: "note", mindId } as const;
  const inItsApp = (each: AgentPairing, openChat = false) =>
    void askAgent(each, mindId, { kind: "check" }, undefined, { openChat });
  // An agent that can run it in the background does so again; any other is asked by its link.
  const ask = async (each: AgentPairing) => {
    if (
      (byLink && each.id === agent.id) ||
      !(await checkInBackground(note, each.id, { again: waiting === "none" }))
    )
      inItsApp(each);
  };
  const can = checkers ?? [];
  const byApp = (agents ?? []).filter(
    (each) => each.id !== agent.id && !can.some((one) => one.client === each.client),
  );
  // An AI still connected whose program is gone is in none of the lists either: the card says that.
  const gone =
    problem === "missing" && (pairings === null || pairings.some((each) => each.id === agent.id));
  // Its Folders changed, the Note moved or it was disconnected since it was asked: asking it again
  // would be refused.
  const cantAsk =
    !gone &&
    agents !== null &&
    connected !== null &&
    ![...agents, ...noteAgents].some((each) => each.id === agent.id);
  const offered = (cantAsk || (background === true && anotherCanCheck(problem))) && can.length > 0;
  const onContinue = inNote || cantAsk ? undefined : () => inItsApp(agent, true);
  const sharedText = state === "failed" && !cantAsk ? asked.asked.problem?.sharedText : undefined;
  const before = sharedText
    ? countItAction(sharedText, t, () => void ask(agent))
    : problem === "no-documents"
      ? {
          label: t("checks.addFiles"),
          testId: "checks-asked-add-files",
          onClick: () => void useAppStore.getState().pickDocuments(),
        }
      : fixFirst.before;
  const elsewhere = mendedElsewhere(problem);
  const [instead, ...lessInstead] = cantAsk && !offered ? byApp : [];
  const again = cantAsk ? (
    instead && (
      <LineAction
        action={{
          label: t("agents.ask.action", { agent: instead.name }),
          testId: "checks-asked-line-ask",
          onClick: () => void ask(instead),
        }}
      />
    )
  ) : fixFirst.instead ? (
    <LineAction action={fixFirst.instead} />
  ) : (
    fixFirst.instead !== null &&
    !elsewhere &&
    !sharedText && (
      <LineAction
        action={{
          label: byLink
            ? t("agents.ask.action", { agent: agent.name })
            : problem !== undefined && TRIES_AGAIN.has(problem)
              ? t("agents.asked.tryAgain")
              : t(background ? "agents.asked.checkAgain" : "agents.asked.again"),
          testId: "checks-asked-line-ask",
          onClick: () => void ask(agent),
        }}
      />
    )
  );
  const others = instead ? lessInstead : [...can, ...byApp];
  if (cantAsk && !offered && !instead) {
    if (saidAbove) return null;
    const still = connected.find((each) => each.id === agent.id);
    if (!still) return <CheckNotReady mindId={mindId} readiness={readiness} />;
    return (
      <NoteCantReadLine
        mindId={mindId}
        connected={[still]}
        testId="checks-asked-cant-read"
        className="mind-health-line"
      />
    );
  }
  return (
    <div className="mind-health-line">
      <p role="status" data-testid="checks-asked" data-state={state}>
        {fixFirst.words ?? asked.words}
      </p>
      {asked.said && <p data-testid="checks-asked-said">{asked.said}</p>}
      <div
        role="status"
        data-testid="checks-asked-line"
        className="font-sans text-ui leading-5 break-words text-ink-meta"
      >
        <MetaLine
          as="div"
          parts={[
            before && !cantAsk && <LineAction key="before" action={before} />,
            again && (
              <span key="again" className="inline-flex items-center gap-0.5">
                {again}
                {!offered && (others.length > 0 || onContinue) && (
                  <OtherAgents
                    agents={others}
                    label={(name, each) =>
                      byApp.includes(each)
                        ? t("agents.ask.action", { agent: name })
                        : checkWith(each)
                    }
                    onAsk={(each) => void ask(each)}
                    {...(onContinue && { onContinue })}
                    testId="checks-asked-line"
                  />
                )}
              </span>
            ),
            offered && (
              <CheckWithOther
                key="with"
                checkers={can}
                asked={byApp}
                rest={rest}
                onPress={(each) => void ask(each)}
                {...(onContinue && { onContinue })}
                testId="checks-asked-line"
              />
            ),
            // Its app may be signed in where its command line isn't.
            background === true &&
              agent.client === "codex" &&
              !cantAsk &&
              (problem === "signed-out" || problem === "too-old") && (
                <LineAction
                  key="app"
                  action={{
                    label: t("agents.ask.action", { agent: agent.name }),
                    testId: "checks-asked-line-app",
                    onClick: () => inItsApp(agent),
                  }}
                />
              ),
            // Nothing here helps until the User changed it in the program: the Note's Check comes back.
            elsewhere && (
              <LineAction
                key="close"
                action={{
                  label: t("checks.close"),
                  testId: "checks-asked-line-close",
                  onClick: () => forgetAsked({ kind: "check", mindId }),
                }}
              />
            ),
          ]}
        />
      </div>
    </div>
  );
}
