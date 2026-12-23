import { type ReactNode, useEffect, useRef, useState } from "react";
import { type AgentClient, type AgentPairing, ALL_SHARED_ID } from "../../../../core/api";
import { useAgentClients, useAgentPairingsRead } from "../../agentNote";
import {
  cancelClaudeCodeInstall,
  resetClaudeCodeInstall,
  startClaudeCodeInstall,
  useClaudeCodeInstallAvailability,
  useClaudeCodeInstallStarting,
  useClaudeCodeInstallState,
} from "../../claudeCodeInstall";
import { core } from "../../core";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { setupProblem } from "../agents/agentWords";
import { AgentSecretNotice, connectManyAgents, useSecretStorage } from "../agents/connectShared";
import { ChevronDownLineIcon, ChevronRightLineIcon, MoreLineIcon } from "../icons";
import { ProblemMark } from "../ProblemLine";
import { ReadProblem } from "../ReadProblem";
import { buttonStyle, dialogTextClass } from "../ui";
import { AnotherApp } from "./AnotherApp";
import { ChatGptOfferRow, InstallOfferRow } from "./ClaudeCodeInstallLine";
import { SetupPanel, type StepPlace } from "./SetupPanel";
import { YourAiAfter } from "./YourAiAfter";
import { YourAiConsent } from "./YourAiConsent";
import { asListed, firstTicked, foundApps, notConnected, shownApps } from "./yourAiList";
import {
  appChoiceClass,
  type Choice,
  ConnectSpacer,
  type Done,
  FoundRow,
  listClass,
  rowClass,
  StepFoot,
  useAwaitingInstall,
  useDelayedWaiting,
} from "./yourAiParts";

type View =
  | { kind: "list" }
  | { kind: "another" }
  | { kind: "app"; client: AgentClient }
  | { kind: "after"; done: readonly Done[]; installs: boolean; choice: Choice };

/**
 * The first run's Your AI step (#3791): the AI apps on this computer as one list, one tick each, the
 * first of them ticked; one sentence of what connecting lets them read, with Details; one Connect.
 * Connecting moves on by itself once every app chosen works; while one still needs the User, its
 * row says what is left, with the one button that does it. With only the Claude app found, the same
 * Connect downloads and connects Claude Code too, as the row and the consent say first. With none
 * found, Claude Code is offered to install and ChatGPT to get, and any other app is reached through
 * Another app….
 */
export function YourAiStep({ place }: { place: StepPlace }) {
  const t = useT();
  const clients = useAgentClients();
  const pairingsRead = useAgentPairingsRead();
  const availability = useClaudeCodeInstallAvailability();
  const install = useClaudeCodeInstallState();
  const localOnly = useAppStore((state) => state.embedding?.localOnly === true);
  const starting = useClaudeCodeInstallStarting();
  const [view, setView] = useState<View>({ kind: "list" });
  // Claude Code installed by a press the User then took back: it stays, and the step says so.
  const [kept, setKept] = useState(false);

  // An install this step started and the User left by Back, Set up later or any other way: what
  // hasn't happened yet doesn't. Its download stops, and so does a sign-in still waiting.
  const ours = useRef(false);
  const pending = useRef(false);
  pending.current =
    starting || install.kind === "installing" || install.kind === "awaiting-sign-in";
  useEffect(
    () => () => {
      if (ours.current && pending.current) void cancelClaudeCodeInstall();
    },
    [],
  );
  const startInstall = () => {
    ours.current = true;
    void startClaudeCodeInstall();
  };

  // Esc leaves Another app… for the list, once nothing inside has taken the key.
  const away = view.kind === "another" || view.kind === "app";
  useEffect(() => {
    if (!away) return;
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setView((current) => (current.kind === "app" ? { kind: "another" } : { kind: "list" }));
    };
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [away]);

  const loading =
    clients.state === "loading" || pairingsRead.state === "loading" || availability === null;
  const pairingsProblem =
    pairingsRead.state === "failed" ? (
      <ReadProblem
        words={t("setupPage.ai.connections.failed")}
        read={pairingsRead}
        testId="setup-connections-problem"
      />
    ) : null;
  const pairings = pairingsRead.state === "ready" ? pairingsRead.data : [];
  const all = clients.state === "ready" ? clients.data : [];
  // While its install goes on, or stopped with something left to do, Claude Code is its install
  // row, with that state's words and button, though its download already put it here.
  const installShown = install.kind !== "idle" && install.kind !== "signed-in";
  const claudeCodeHere =
    install.kind === "signed-in" || (availability?.installed === true && !installShown);
  const found = foundApps(all, claudeCodeHere).filter(
    (client) => !(installShown && client.id === "claude-code"),
  );
  const claudeCode = all.find((client) => client.id === "claude-code") ?? null;
  // Claude Code is installed in the same press only where nothing installs one already.
  const installs =
    !localOnly &&
    availability?.supported === true &&
    !availability.cliAgentPresent &&
    !claudeCodeHere &&
    claudeCode !== null &&
    found.length === 1 &&
    found[0]?.id === "claude-desktop";

  if (view.kind === "another" || view.kind === "app") {
    return (
      <AnotherApp
        place={place}
        clients={all.filter(
          (c) => c.id !== "custom-acp" && (c.id === "other" || !found.some((e) => e.id === c.id)),
        )}
        chosen={view.kind === "app" ? asListed(view.client, all) : null}
        onChoose={(client) => setView({ kind: "app", client })}
        onBack={() => setView(view.kind === "app" ? { kind: "another" } : { kind: "list" })}
        onDone={(done, choice) =>
          // Only while the User is still on that app's sheet: one they left stays left.
          setView((current) =>
            current.kind === "app" && current.client.id === done.client.id
              ? { kind: "after", done: [done], installs: false, choice }
              : current,
          )
        }
      />
    );
  }
  if (view.kind === "after") {
    return (
      <YourAiAfter
        place={place}
        done={view.done}
        installs={view.installs}
        choice={view.choice}
        claudeCode={claudeCode}
        pairings={pairings}
        onDone={(update) =>
          setView((current) =>
            current.kind === "after" ? { ...current, done: update(current.done) } : current,
          )
        }
        onUndo={(installKept) => {
          setKept(installKept);
          setView({ kind: "list" });
        }}
        onInstallStart={startInstall}
      />
    );
  }
  return (
    <FoundList
      place={place}
      loading={loading}
      pairingsProblem={pairingsProblem}
      problem={
        clients.state === "failed" ? (
          <ReadProblem
            words={t("setupPage.agents.failed")}
            read={clients}
            testId="setup-agents-problem"
          />
        ) : null
      }
      all={all}
      found={found}
      pairings={pairings}
      installs={installs ? claudeCode : null}
      kept={kept}
      offersInstall={
        (found.length === 0 || installShown) &&
        !localOnly &&
        availability?.supported === true &&
        claudeCode !== null
      }
      onAnother={() => setView({ kind: "another" })}
      onInstallStart={startInstall}
      onConnected={(done, choice, installed) =>
        setView({ kind: "after", done, installs: installed, choice })
      }
    />
  );
}

function FoundList({
  place,
  loading,
  pairingsProblem,
  problem,
  all,
  found,
  pairings,
  installs,
  kept,
  offersInstall,
  onAnother,
  onInstallStart,
  onConnected,
}: {
  place: StepPlace;
  loading: boolean;
  pairingsProblem: ReactNode;
  problem: ReactNode;
  all: readonly AgentClient[];
  found: readonly AgentClient[];
  pairings: readonly AgentPairing[];
  /** Claude Code, when the same Connect also downloads and connects it. */
  installs: AgentClient | null;
  kept: boolean;
  offersInstall: boolean;
  onAnother(): void;
  onInstallStart(): void;
  onConnected(done: readonly Done[], choice: Choice, installed: boolean): void;
}) {
  const t = useT();
  const awaiting = useAwaitingInstall();
  const showWaiting = useDelayedWaiting(loading);
  const [ticks, setTicks] = useState<ReadonlySet<string> | null>(null);
  const [open, setOpen] = useState(false);
  // A press still connecting: its consent and its button stay as they were when it was pressed.
  const [pressed, setPressed] = useState<{
    apps: readonly AgentClient[];
    installs: AgentClient | null;
  } | null>(null);
  const [problemLine, setProblemLine] = useState<string | null>(null);
  const [propose, setPropose] = useState(true);
  // A press still connecting when the User goes back or on starts nothing more, and moves them
  // nowhere once it lands; what it connected shows as Connected, with Undo, when they come back.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const first = firstTicked(found, pairings);
  const ticked = ticks ?? new Set(first ? [first] : []);
  const chosen = notConnected(found, pairings).filter((client) => ticked.has(client.id));
  const pairingOf = (client: AgentClient) => pairings.find((each) => each.client === client.id);
  const waitingForUser = (client: AgentClient, pairing: AgentPairing | null): boolean => {
    if (!pairing) return false;
    if (client.setup === "bundle" || client.setup === "link") {
      return awaiting === null ? true : awaiting.includes(pairing.id);
    }
    if (client.noteConversationReady) return false;
    return (client.setup === "command" || client.setup === "manual") && pairing.lastUsedAt === null;
  };
  // Claude Code comes with the Claude app's Connect only while that app is ticked and not connected.
  const installsNow = chosen.some((client) => client.id === "claude-desktop") ? installs : null;
  const asked = pressed?.apps ?? chosen;
  const askedInstalls = pressed ? pressed.installs : installsNow;
  const secretState = useSecretStorage(asked.map((each) => each.id).join(","));
  const { canKeepKey } = secretState;
  const shown = shownApps(found, ticked, open);
  const folded = found.length - shown.length;
  const anyConnected = pairings.some((pairing) => {
    const client =
      found.find((each) => each.id === pairing.client) ??
      all.find((each) => each.id === pairing.client);
    return !client || !waitingForUser(client, pairing);
  });
  const anyWaiting = found.some((client) => waitingForUser(client, pairingOf(client) ?? null));

  const toggle = (client: AgentClient, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(client.id);
    else next.delete(client.id);
    setTicks(next);
  };

  const connect = async () => {
    if (pressed || chosen.length === 0) return;
    setPressed({ apps: chosen, installs: installsNow });
    setProblemLine(null);
    try {
      const outcomes = await connectManyAgents(
        chosen,
        { folderIds: [ALL_SHARED_ID], propose },
        { enable: true, stillWanted: () => here.current },
      );
      if (!here.current) return;
      if (installsNow) onInstallStart();
      if (outcomes.some((each) => each.kind === "connected" && each.client.id === "claude-code")) {
        void resetClaudeCodeInstall();
      }
      // Every app works already: first run moves on, with nothing left to show here.
      if (
        !installsNow &&
        outcomes.every((each) => each.kind === "connected" && each.result.kind === "wrote")
      ) {
        place.next();
        return;
      }
      onConnected(
        outcomes.map((each) =>
          each.kind === "connected"
            ? { client: each.client, pairingId: each.pairing.id, result: each.result }
            : { client: each.client, error: each.error },
        ),
        { propose },
        installsNow !== null,
      );
    } catch (error) {
      if (here.current) setProblemLine(setupProblem(error, t));
      else useAppStore.getState().reportError(error);
    } finally {
      if (here.current) setPressed(null);
    }
  };

  const undo = async (pairing: AgentPairing) => {
    setProblemLine(null);
    try {
      await core.undoAgentSetup(pairing.id);
    } catch (error) {
      setProblemLine(setupProblem(error, t));
    }
  };

  const blocked = loading || pairingsProblem !== null;
  const main =
    blocked || (found.length === 0 && !anyConnected && !pressed) ? (
      <ConnectSpacer />
    ) : pressed || chosen.length > 0 || (!anyConnected && !anyWaiting) ? (
      <button
        type="button"
        data-testid="setup-connect"
        disabled={pressed !== null || chosen.length === 0 || !canKeepKey}
        onClick={() => void connect()}
        className={buttonStyle("primary", "lg")}
      >
        {t("setupPage.ai.connect")}
      </button>
    ) : (
      <button
        type="button"
        data-testid="setup-next"
        disabled={!anyConnected}
        onClick={place.next}
        className={buttonStyle("primary", "lg")}
      >
        {t("setupPage.continue")}
      </button>
    );

  return (
    <SetupPanel
      place={place}
      view="ai"
      ready={!blocked}
      title={t("setupPage.ai.title")}
      lead={
        blocked ? "" : t(found.length > 0 ? "setupPage.ai.lead.found" : "setupPage.ai.lead.none")
      }
      foot={
        <StepFoot
          place={place}
          later={blocked || !anyConnected || chosen.length > 0 || pressed !== null}
          main={main}
        />
      }
    >
      <div className="flex min-h-[248px] flex-col gap-4">
        {loading ? (
          showWaiting ? (
            <p
              data-testid="setup-ai-loading"
              role="status"
              className="text-ui leading-5 text-ink-meta"
            >
              {t("setupPage.ai.loading")}
            </p>
          ) : null
        ) : pairingsProblem ? (
          pairingsProblem
        ) : (
          <>
            {problem}
            <ul data-testid="setup-apps" aria-label={t("setupPage.ai.title")} className={listClass}>
              {offersInstall && <InstallOfferRow onStart={onInstallStart} />}
              {found.length === 0 && <ChatGptOfferRow clients={all} />}
              {shown.map((client) => {
                const pairing = pairingOf(client) ?? null;
                return (
                  <FoundRow
                    key={client.id}
                    client={client}
                    pairing={pairing}
                    waiting={waitingForUser(client, pairing)}
                    ticked={ticked.has(client.id)}
                    installs={askedInstalls !== null && client.id === "claude-desktop"}
                    busy={pressed !== null}
                    onTick={(on) => toggle(client, on)}
                    onUndo={(each) => void undo(each)}
                  />
                );
              })}
              {folded > 0 && (
                <li className={rowClass}>
                  <button
                    type="button"
                    data-testid="setup-apps-more"
                    aria-expanded={false}
                    onClick={() => setOpen(true)}
                    className={`${appChoiceClass} text-left text-ui text-ink-secondary hover:text-ink`}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-chip text-small leading-none text-ink-secondary"
                    >
                      +{folded}
                    </span>
                    <span className="min-w-0 flex-1">
                      {t("setupPage.ai.moreFound", { count: folded })}
                    </span>
                    <ChevronDownLineIcon aria-hidden="true" className="shrink-0" />
                  </button>
                </li>
              )}
              <li className={rowClass}>
                <button
                  type="button"
                  data-testid="setup-another-app"
                  onClick={onAnother}
                  className={`${appChoiceClass} text-left text-ui text-ink-secondary hover:text-ink`}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-chip text-ui leading-none text-ink-secondary"
                  >
                    <MoreLineIcon />
                  </span>
                  <span className="min-w-0 flex-1">{t("setupPage.ai.another")}</span>
                  <ChevronRightLineIcon aria-hidden="true" className="shrink-0" />
                </button>
              </li>
            </ul>
            {kept && (
              <p data-testid="setup-install-kept" role="status" className={dialogTextClass}>
                {t("setupPage.ai.install.kept")}
              </p>
            )}
            {asked.length > 0 && (
              <YourAiConsent
                chosen={asked}
                installs={askedInstalls}
                propose={propose}
                onPropose={setPropose}
              />
            )}
            <AgentSecretNotice state={secretState} />
            {problemLine && (
              <p data-testid="setup-connect-problem" role="alert" className={dialogTextClass}>
                <ProblemMark />
                {problemLine}
              </p>
            )}
          </>
        )}
      </div>
    </SetupPanel>
  );
}
