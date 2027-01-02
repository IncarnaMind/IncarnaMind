import { Fragment, useCallback, useState } from "react";
import type { AgentClient, AgentPairing, LibraryGroup } from "../../../../core/api";
import { unitsOf } from "../../../../shared/i18n/join";
import {
  resetClaudeCodeInstall,
  useClaudeCodeInstallAvailability,
  useClaudeCodeInstallState,
} from "../../claudeCodeInstall";
import { core } from "../../core";
import { useLanguage, useT } from "../../i18n";
import { noModelSetUp } from "../../noModelSetUp";
import { useAppStore } from "../../store";
import { InlinePath } from "../PathText";
import { ProblemLine, ProblemMark } from "../ProblemLine";
import { SLOT, Slotted } from "../Slotted";
import {
  SettingsGroup,
  SettingsRow,
  SettingsRowAction,
  SettingsSection,
  SettingsSwitchRow,
} from "../settings/SettingsGroup";
import { buttonStyle, noticeClass } from "../ui";
import { useAgentFinder } from "./AgentFinder";
import { AgentChip, AgentMark } from "./AgentMark";
import { AgentPairingRow, type JustSetUp } from "./AgentPairingRow";
import { DisconnectAll, RepairAll, useAgentsNeedingRepair } from "./AllAgentsActions";
import { clientName, kindWords } from "./agentWords";
import { ClaudeCodeInstallRow } from "./ClaudeCodeInstallRow";
import { ConnectAgentDialog } from "./ConnectAgentDialog";
import { type AgentChoice, useAgentConnection } from "./ConnectAgentFields";
import { ConnectManyDialog } from "./ConnectManyDialog";
import { type ManyAgentsChoice, useManyAgentConnection } from "./ConnectManyFields";
import { CustomAcpProgramRow } from "./CustomAcpProgramRow";
import { AgentSecretNotice, useSecretStorage } from "./connectShared";
import { leftBehindBy } from "./leftBehind";
import { OwnAiProgramsSection, RefreshProgramsButton } from "./OwnAiProgramsSection";
import { type AgentsRead, useAgentsRead } from "./useAgentsRead";
import { useSignedInHandoff } from "./useSignedInHandoff";

export { type AgentsRead, useAgentsRead };

/** One empty list for every read before the Library is: a new one each time would redraw forever. */
const NO_FOLDERS: readonly LibraryGroup[] = [];
const NO_PAIRINGS: readonly AgentPairing[] = [];

/**
 * Settings › AI › Your AI (#351, #3645): the AI the User already uses (Claude Code, Codex, Claude's
 * app…), searching what they share, with checked Citations. It leads the page. While nothing is
 * set up it lists the agents to connect, those on this computer first; otherwise each connected
 * agent's row (what it reads, its activity, Disconnect) and one row that unfolds the same list,
 * without the agents already connected. Connect turns connecting on first, as the setup's Your AI
 * step does, so there is no switch to find before it; a User who has turned connecting off keeps
 * the switch until they turn it on again. A row is one entry of the list in
 * src/core/agents/clients.ts. Connect asks once, in plain words, what the agent may read and where
 * that goes, then sets it up in one click where the agent allows it (see src/core/agents/setup.ts).
 */
export function YourAiSection({
  settings,
  failed,
  clients,
  clientsFailed,
  switchShown,
  setSettings,
  retry,
  refreshing = false,
  refreshClients,
}: AgentsRead) {
  const t = useT();
  const language = useLanguage();
  const reportError = useAppStore((state) => state.reportError);
  const openSettings = useAppStore((state) => state.openSettings);
  const folders = useAppStore((state) => state.library?.groups ?? NO_FOLDERS);
  const noModel = useAppStore((state) => noModelSetUp(state.chatReadiness));
  const installAvailability = useClaudeCodeInstallAvailability();
  const installState = useClaudeCodeInstallState();
  const [connecting, setConnecting] = useState<AgentClient | null>(null);
  const [manyClients, setManyClients] = useState<readonly AgentClient[] | null>(null);
  const connection = useAgentConnection();
  const many = useManyAgentConnection();
  const [justSetUp, setJustSetUp] = useState<JustSetUp | null>(null);
  // What a Disconnect left, said until the page goes.
  const [leftBehind, setLeftBehind] = useState<ReturnType<typeof leftBehindBy>>([]);
  const [addingAnother, setAddingAnother] = useState(false);
  const [focusCustomAcp, setFocusCustomAcp] = useState(false);

  const connected = settings?.pairings ?? NO_PAIRINGS;
  const repair = useAgentsNeedingRepair(connected);
  const hasClaudeCodePairing = connected.some((each) => each.client === "claude-code");
  const inUse = new Set(connected.map((pairing) => pairing.client));
  const installUnderWay = installState.kind !== "idle";
  const showInstallRow =
    !hasClaudeCodePairing &&
    installAvailability?.supported === true &&
    (!installAvailability.cliAgentPresent ||
      (installUnderWay && installState.kind !== "signed-in"));
  const foundPrograms = (clients ?? []).filter(
    (c) => c.id !== "custom-acp" && c.noteConversation === true && c.noteConversationReady === true,
  );
  const foundProgramIds = new Set<string>(foundPrograms.map((client) => client.id));
  const hasInstalledToConnect = (clients ?? []).some(
    (c) =>
      c.id !== "custom-acp" &&
      c.id !== "other" &&
      c.installed &&
      !inUse.has(c.id) &&
      !foundProgramIds.has(c.id) &&
      !(showInstallRow && c.id === "claude-code"),
  );
  // Keep Your AI folded to a single row when a chat model is already set up and nothing is connected.
  const showPrograms =
    (foundPrograms.length > 0 || Boolean(settings?.customAcpCommand) || clients !== null) &&
    (noModel || connected.length > 0 || addingAnother);
  const secretState = useSecretStorage("", showPrograms);
  // Open while nothing is connected (unless only local CLI programs were found, with no installed
  // desktop/IDE app waiting to connect); otherwise one row unfolds it.
  const listed =
    (connected.length === 0 && noModel && (foundPrograms.length === 0 || hasInstalledToConnect)) ||
    addingAnother;

  const openClaudeCodeConnect = useCallback(() => {
    const claudeCode = clients?.find((each) => each.id === "claude-code");
    if (claudeCode) {
      connection.clearProblem();
      setConnecting(claudeCode);
    }
  }, [clients, connection]);

  useSignedInHandoff(
    installState.kind === "signed-in",
    !hasClaudeCodePairing && clients?.some((each) => each.id === "claude-code") === true,
    openClaudeCodeConnect,
  );

  const keepDesktop = useCallback(() => {
    if (connected.some((each) => each.client === "claude-desktop")) return;
    const desktop = clients?.find((each) => each.id === "claude-desktop");
    if (desktop) {
      connection.clearProblem();
      setConnecting(desktop);
    }
  }, [clients, connected, connection]);

  const { search, searching, shown, showClient, showPairing } = useAgentFinder(
    clients,
    connected,
    listed && !clientsFailed,
    addingAnother,
  );

  if (failed) {
    return (
      <SettingsSection testId="agents-connected" title={t("setupPage.ai.title")}>
        <ProblemLine
          testId="agents-read-failed"
          action={{ label: t("answer.error.retry"), onClick: retry }}
        >
          <ProblemMark />
          {t("agents.settings.readFailed")}
        </ProblemLine>
      </SettingsSection>
    );
  }
  if (!settings) return null;

  const turn = (enabled: boolean) => core.setAgentsEnabled(enabled).then(setSettings, reportError);

  const allow = async (client: AgentClient, choice: AgentChoice) => {
    const done = await connection.connect(client, choice, { enable: true });
    if (!done) return;
    setJustSetUp(done);
    setLeftBehind([]);
    setConnecting(null);
    setAddingAnother(false);
    if (client.id === "claude-code") void resetClaudeCodeInstall();
  };

  const installRow = showInstallRow && (installUnderWay || showClient("claude-code")) && (
    <ClaudeCodeInstallRow
      pairings={connected}
      onSignedIn={openClaudeCodeConnect}
      onKeepDesktop={keepDesktop}
    />
  );

  const clientRow = (client: AgentClient) => (
    <SettingsRow
      key={client.id}
      data-testid="agent-client"
      data-client={client.id}
      leading={<AgentMark id={client.id} name={clientName(client, t)} />}
      label={clientName(client, t)}
      detail={kindWords(client, t)}
      control={
        <span className="flex items-center gap-3">
          {client.installed && <AgentChip>{t("setupPage.agent.found")}</AgentChip>}
          <button
            type="button"
            data-testid="agent-connect"
            aria-label={t("agents.settings.connectNamed", { agent: clientName(client, t) })}
            onClick={() => setConnecting(client)}
            className={buttonStyle("secondary", "sm")}
          >
            {t("agents.settings.connectButton")}
          </button>
        </span>
      }
    />
  );

  const tickedOnly = new Set(settings.tickedOnly ?? []);
  const missingPrograms = (clients ?? []).filter(
    (c) =>
      c.id !== "custom-acp" &&
      c.noteConversation === true &&
      c.noteConversationReady !== true &&
      !c.installed &&
      !inUse.has(c.id) &&
      !(showInstallRow && c.id === "claude-code"),
  );
  const missingProgramIds = new Set(missingPrograms.map((client) => client.id));
  const otherConnected = connected.filter(
    (p) =>
      p.client !== "custom-acp" && !(p.client && foundProgramIds.has(p.client)) && showPairing(p),
  );
  const externalConnected = searching
    ? []
    : connected.filter((pairing) => !tickedOnly.has(pairing.id));
  // A program IncarnaMind starts, gone from the computer: its card says so where the foot sent the
  // User (#4292). One connected from outside runs as that app does.
  const programMissing = (pairing: AgentPairing) => {
    const client = clients?.find((each) => each.id === pairing.client);
    return client && !client.installed && tickedOnly.has(pairing.id)
      ? { missing: client.installUrl ?? null }
      : {};
  };
  const toConnect = shown.filter(
    (c) =>
      c.id !== "custom-acp" &&
      (c.id === "other" ||
        (!inUse.has(c.id) &&
          !(showInstallRow && c.id === "claude-code") &&
          !(
            foundPrograms.length > 0 &&
            (foundProgramIds.has(c.id) || missingProgramIds.has(c.id))
          ))),
  );
  const foundToConnect = toConnect.filter((client) => client.installed && client.id !== "other");

  const openConnectMany = () => {
    many.clear();
    setManyClients(foundToConnect);
  };

  const allowMany = async (choice: ManyAgentsChoice) => {
    const outcomes = await many.connectAll(choice, { enable: true });
    if (outcomes?.some((each) => each.kind === "connected")) {
      setLeftBehind([]);
      setAddingAnother(false);
    }
  };

  const hasCustomAcp = Boolean(settings.customAcpCommand?.trim());
  const customAcpHidden = !showClient("custom-acp");
  const customAcpRow = (
    <CustomAcpProgramRow
      settings={settings}
      folders={folders}
      canKeepKey={secretState.canKeepKey}
      hidden={customAcpHidden}
      focusEditOnMount={hasCustomAcp && focusCustomAcp}
      onConfigured={() => setFocusCustomAcp(true)}
      onFocused={() => setFocusCustomAcp(false)}
      onSecretStorageError={secretState.retry}
      onSettingsChange={setSettings}
    />
  );
  const showConfiguredCustomAcp = hasCustomAcp && !customAcpHidden;
  const showUnconfiguredCustomAcp = !hasCustomAcp && !customAcpHidden;

  const connectAllRow =
    !searching && foundToConnect.length >= 2 ? (
      <SettingsRow
        data-testid="agents-connect-all-row"
        label={t("agents.connectAll.row", { count: foundToConnect.length })}
        detail={t("agents.connectAll.rowDetail", {
          apps: unitsOf(
            foundToConnect.map((client) => clientName(client, t)),
            language,
          ),
        })}
        control={
          <button
            type="button"
            data-testid="agents-connect-all"
            onClick={openConnectMany}
            className={buttonStyle("primary", "sm")}
          >
            {t("agents.connectAll.button", { count: foundToConnect.length })}
          </button>
        }
      />
    ) : null;

  return (
    <section data-testid="agents-settings" className="flex flex-col gap-6">
      {connected.length === 0 && (
        <p data-testid="ai-lede" className="px-4 text-ui leading-5 text-ink-meta">
          {t("agents.settings.intro")}
        </p>
      )}

      {settings.enabled && settings.paused === "local-mode" && (
        <p data-testid="agents-paused" role="status" className={noticeClass}>
          {t("agents.settings.paused")}
          <span aria-hidden="true"> · </span>
          <button
            type="button"
            data-testid="agents-paused-open"
            onClick={() => openSettings("ai", "local-mode")}
            className="rounded-sm text-accent underline-offset-2 hover:underline"
          >
            {t("agents.settings.paused.open")}
          </button>
        </p>
      )}

      {leftBehind.map((each) => (
        <p
          key={each.paths.join("\n")}
          data-testid={
            each.words === "agents.settings.skillLeft" ? "agent-skill-left" : "agent-settings-left"
          }
          role="status"
          className={noticeClass}
        >
          <Slotted
            message={t(each.words, { agent: each.agent, path: SLOT })}
            slot={each.paths.map((path, at) => (
              <Fragment key={path}>
                {at > 0 && (language === "zh-CN" ? "、" : ", ")}
                <InlinePath path={path} />
              </Fragment>
            ))}
          />
        </p>
      ))}

      <SettingsSection
        testId="agents-connected"
        title={t("setupPage.ai.title")}
        action={
          <>
            <RepairAll
              ids={externalConnected
                .filter((pairing) => repair.needs?.has(pairing.id))
                .map((pairing) => pairing.id)}
              ready={repair.needs !== null}
              onRepaired={() => void repair.read()}
            />
            {showPrograms && foundPrograms.length === 0 && (
              <RefreshProgramsButton
                refreshing={refreshing}
                onRefresh={() => (refreshClients ?? retry)()}
              />
            )}
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {search}
          {installRow && installUnderWay && <SettingsGroup>{installRow}</SettingsGroup>}
          {showPrograms && <AgentSecretNotice state={secretState} />}
          {showPrograms && foundPrograms.length > 0 && (
            <OwnAiProgramsSection
              found={foundPrograms.filter((client) => showClient(client.id))}
              missing={missingPrograms.filter((client) => showClient(client.id))}
              settings={settings}
              folders={folders}
              repairNeeds={repair.needs}
              justSetUp={justSetUp}
              refreshing={refreshing}
              canKeepKey={secretState.canKeepKey}
              onSecretStorageError={secretState.retry}
              onRefresh={() => (refreshClients ?? retry)()}
              onSettingsChange={setSettings}
              onSetUpExternal={(client) => {
                connection.clearProblem();
                setConnecting(client);
              }}
              onConnectMissing={(client) => {
                connection.clearProblem();
                setConnecting(client);
              }}
              onRepaired={() => void repair.read()}
              onUndone={() => setJustSetUp(null)}
              onInstallReopened={(pairingId, rotated) =>
                setJustSetUp({
                  pairingId,
                  result: { kind: "opened", how: "bundle" },
                  rotated,
                })
              }
              onDisconnected={(agent, left) => setLeftBehind(leftBehindBy([{ agent, left }]))}
            />
          )}
          {(otherConnected.length > 0 ||
            hasCustomAcp ||
            (switchShown && connected.length > 0) ||
            !listed ||
            (installRow && !installUnderWay)) && (
            <SettingsGroup
              hidden={
                otherConnected.length === 0 &&
                !showConfiguredCustomAcp &&
                !(switchShown && connected.length > 0) &&
                listed &&
                !(installRow && !installUnderWay)
              }
            >
              {switchShown && connected.length > 0 && (
                <SettingsSwitchRow
                  label={t("agents.settings.switch")}
                  detail={t(
                    settings.enabled ? "agents.settings.switch.on" : "agents.settings.switch.off",
                  )}
                  checked={settings.enabled}
                  onChange={(on) => void turn(on)}
                  switchTestId="agents-enabled"
                />
              )}
              {otherConnected.map((pairing) => (
                <AgentPairingRow
                  key={pairing.id}
                  pairing={pairing}
                  skillInstalled={settings.skills.includes(pairing.id)}
                  skillOutOfDate={settings.skillsOutOfDate.includes(pairing.id)}
                  awaitingInstall={settings.awaitingInstall.includes(pairing.id)}
                  shimOutOfDate={settings.shimsOutOfDate.includes(pairing.id)}
                  broken={repair.needs?.has(pairing.id) ?? false}
                  {...programMissing(pairing)}
                  onRepaired={() => void repair.read()}
                  isBundleClient={
                    clients?.some(
                      (each) => each.id === pairing.client && each.setup === "bundle",
                    ) ?? false
                  }
                  sealedCheckBlocked={
                    clients?.find((each) => each.id === pairing.client)?.sealedCheckBlocked
                  }
                  folders={folders}
                  justSetUp={justSetUp}
                  onUndone={() => setJustSetUp(null)}
                  onInstallReopened={(rotated) =>
                    setJustSetUp({
                      pairingId: pairing.id,
                      result: { kind: "opened", how: "bundle" },
                      rotated,
                    })
                  }
                  onDisconnected={(agent, left) => setLeftBehind(leftBehindBy([{ agent, left }]))}
                />
              ))}
              {hasCustomAcp && customAcpRow}
              {!installUnderWay && installRow}
              {!listed && connectAllRow}
              {!listed && (
                <SettingsRowAction
                  testId="agents-connect-another"
                  label={t(
                    connected.length > 0 || showPrograms
                      ? "agents.settings.connectAnother"
                      : "agents.settings.connectFirst",
                  )}
                  onClick={() => setAddingAnother(true)}
                />
              )}
            </SettingsGroup>
          )}
          <DisconnectAll
            pairings={externalConnected}
            onDisconnected={(left) => setLeftBehind(leftBehindBy(left))}
          />
          {(listed || showPrograms) && clientsFailed && (
            <ProblemLine
              testId="agents-list-failed"
              action={{ label: t("answer.error.retry"), onClick: retry }}
            >
              <ProblemMark />
              {t("agents.settings.listFailed")}
            </ProblemLine>
          )}
          {listed &&
            (clients || clientsFailed) &&
            (connectAllRow !== null || toConnect.length > 0 || !hasCustomAcp) && (
              <SettingsGroup
                data-testid="agents-list"
                hidden={
                  connectAllRow === null &&
                  (clientsFailed || toConnect.length === 0) &&
                  !showUnconfiguredCustomAcp
                }
              >
                {!clientsFailed && connectAllRow}
                {!clientsFailed && toConnect.map(clientRow)}
                {!hasCustomAcp && customAcpRow}
              </SettingsGroup>
            )}
        </div>
      </SettingsSection>

      <ConnectAgentDialog
        client={connecting && (clients?.find((c) => c.id === connecting.id) ?? connecting)}
        busy={connection.busy}
        problem={connection.problem}
        onAllow={(choice) => connecting && void allow(connecting, choice)}
        onClose={() => {
          if (connecting?.id === "claude-code" && installState.kind === "signed-in") {
            void resetClaudeCodeInstall();
          }
          setConnecting(null);
          connection.clearProblem();
          secretState.retry();
        }}
      />

      <ConnectManyDialog
        open={manyClients !== null}
        clients={manyClients ?? []}
        busy={many.busy}
        problem={many.problem}
        outcomes={many.outcomes}
        undone={many.undone}
        onAllow={(choice) => void allowMany(choice)}
        onUndo={many.undoOne}
        onRetry={many.retryOne}
        onClose={() => {
          if (many.busy) return;
          setManyClients(null);
          many.clear();
          secretState.retry();
        }}
      />
    </section>
  );
}
