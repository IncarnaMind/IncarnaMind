/**
 * Command-line AI programs in Settings › AI: lists programs found on the computer with a single
 * tick (consent + internal pairing, no files written), an optional expandable step to also set up
 * IncarnaMind inside the program itself, and a muted list of programs not yet found with install
 * links.
 *
 * Layout and row-disclosure behaviour adapted from Orca
 * (https://github.com/stablyai/orca, commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License (see NOTICE):
 *   - src/renderer/src/components/settings/agents/launch/AgentDetectionCatalog.tsx
 *   - src/renderer/src/components/settings/agents/launch/AgentCatalogRow.tsx
 */
import { useEffect, useId, useState } from "react";
import type {
  AgentClient,
  AgentClientId,
  AgentDisconnected,
  AgentPairing,
  AgentSettings,
  LibraryGroup,
} from "../../../../core/api";
import { core } from "../../core";
import { useT } from "../../i18n";
import {
  ChevronDownLineIcon,
  ChevronRightLineIcon,
  OpenExternallyIcon,
  RegenerateSmallIcon,
} from "../icons";
import { ProblemLine, ProblemMark } from "../ProblemLine";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "../settings/SettingsGroup";
import { buttonStyle } from "../ui";
import { AgentChip, AgentMark } from "./AgentMark";
import { AgentPairingRow, type JustSetUp } from "./AgentPairingRow";
import { clientName, setupProblem } from "./agentWords";
import { ProgramFoldersControl } from "./PairingFolders";

function programDisplayName(client: AgentClient, t: ReturnType<typeof useT>): string {
  if (client.id === "codex") return "Codex";
  return clientName(client, t);
}

function consentLineFor(client: AgentClient, label: string, t: ReturnType<typeof useT>): string {
  switch (client.id) {
    case "claude-code":
      return t("agents.programs.consent.claude");
    case "codex":
      return t("agents.programs.consent.codex");
    case "opencode":
      return t("agents.programs.consent.opencode");
    case "qwen-code":
      return client.sealedCheckBlocked === "managed-settings"
        ? `${t("agents.programs.consent.qwen")} ${t("agents.connect.background.managedSettings", { agent: label })}`
        : t("agents.programs.consent.qwen");
    case "kimi-code":
      return t("agents.programs.consent.kimi");
    case "antigravity":
      return t("agents.programs.consent.antigravity");
    case "gemini-cli":
      return t("agents.programs.consent.gemini");
    case "goose":
      return t("agents.programs.consent.goose");
    case "custom-acp":
      return t("agents.programs.consent.customAcp");
    default:
      return t("agents.connect.reads.all", { agent: label });
  }
}

export interface OwnAiProgramsSectionProps {
  found: readonly AgentClient[];
  missing: readonly AgentClient[];
  settings: AgentSettings;
  folders: readonly LibraryGroup[];
  repairNeeds: ReadonlySet<string> | null;
  justSetUp: JustSetUp | null;
  refreshing: boolean;
  canKeepKey?: boolean;
  onSecretStorageError?(): void;
  onRefresh(): void;
  onSettingsChange(next: AgentSettings): void;
  onSetUpExternal(client: AgentClient): void;
  onRepaired(): void;
  onUndone(): void;
  onInstallReopened(pairingId: string, rotated?: boolean): void;
  onDisconnected(agent: string, left: AgentDisconnected): void;
}

function FoundProgramRow({
  client,
  pairing,
  ticked,
  checksOnly,
  externallyConfigured,
  settings,
  folders,
  broken,
  justSetUp,
  canKeepKey,
  onSecretStorageError,
  onToggle,
  onSetUpExternal,
  onRepaired,
  onUndone,
  onInstallReopened,
  onDisconnected,
}: {
  client: AgentClient;
  pairing: AgentPairing | null;
  ticked: boolean;
  checksOnly: boolean;
  externallyConfigured: boolean;
  settings: AgentSettings;
  folders: readonly LibraryGroup[];
  broken: boolean;
  justSetUp: JustSetUp | null;
  canKeepKey: boolean;
  onSecretStorageError?(): void;
  onToggle(clientId: AgentClientId, next: boolean): Promise<void>;
  onSetUpExternal(client: AgentClient): void;
  onRepaired(): void;
  onUndone(): void;
  onInstallReopened(pairingId: string, rotated?: boolean): void;
  onDisconnected(agent: string, left: AgentDisconnected): void;
}) {
  const t = useT();
  const label = programDisplayName(client, t);
  const consentLine = consentLineFor(client, label, t);
  const panelId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isJustSetUp = pairing !== null && justSetUp?.pairingId === pairing.id;
  // Closed by default when only ticked; open by default when already externally set up so nothing
  // a User configured earlier is hidden.
  const [externalOpen, setExternalOpen] = useState(externallyConfigured || isJustSetUp);

  useEffect(() => {
    if (isJustSetUp || externallyConfigured) setExternalOpen(true);
  }, [isJustSetUp, externallyConfigured]);

  const handleToggle = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      await onToggle(client.id, next);
    } catch (error) {
      setProblem(setupProblem(error, t));
      if (next) onSecretStorageError?.();
    } finally {
      setBusy(false);
    }
  };

  const showOptionalStep = ticked || externallyConfigured;

  return (
    <SettingsRow
      data-testid="agent-program"
      data-client={client.id}
      data-ticked={ticked ? "true" : "false"}
      align="start"
      leading={<AgentMark id={client.id} name={label} />}
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span>{label}</span>
          {!ticked && checksOnly && <AgentChip>{t("agents.programs.checksOnly")}</AgentChip>}
          {externallyConfigured && (
            <AgentChip>{t("agents.programs.external.configured")}</AgentChip>
          )}
        </span>
      }
      detail={<span data-testid="agent-program-consent">{consentLine}</span>}
      control={
        <SettingsSwitch
          checked={ticked}
          disabled={busy || (!ticked && !canKeepKey)}
          onChange={() => void handleToggle(!ticked)}
          testId="agent-program-toggle"
          ariaLabel={t("agents.programs.toggleAria", { agent: label })}
        />
      }
    >
      {problem && (
        <div className="mb-2 ps-11">
          <ProblemLine testId="agent-program-problem">
            <ProblemMark />
            {problem}
          </ProblemLine>
        </div>
      )}
      {ticked && pairing && (
        <ProgramFoldersControl
          pairing={pairing}
          folders={folders}
          showPropose={externallyConfigured}
        />
      )}
      {showOptionalStep && (
        <div className="ps-11">
          <button
            type="button"
            data-testid="agent-external-toggle"
            aria-expanded={externalOpen}
            aria-controls={panelId}
            onClick={() => setExternalOpen((was) => !was)}
            className="inline-flex items-center gap-1.5 rounded-sm py-0.5 text-small leading-[18px] text-ink-secondary hover:text-ink"
          >
            {externalOpen ? (
              <ChevronDownLineIcon className="size-3.5 shrink-0 text-ink-placeholder" />
            ) : (
              <ChevronRightLineIcon className="size-3.5 shrink-0 text-ink-placeholder" />
            )}
            <span>{t("agents.programs.external.title", { agent: label })}</span>
          </button>
          {externalOpen && (
            <div id={panelId} data-testid="agent-external-panel" className="mt-2">
              {externallyConfigured && pairing ? (
                <div className="rounded-md border border-rule bg-frame/40">
                  <AgentPairingRow
                    pairing={pairing}
                    skillInstalled={settings.skills.includes(pairing.id)}
                    skillOutOfDate={settings.skillsOutOfDate.includes(pairing.id)}
                    awaitingInstall={settings.awaitingInstall.includes(pairing.id)}
                    shimOutOfDate={settings.shimsOutOfDate.includes(pairing.id)}
                    isBundleClient={false}
                    sealedCheckBlocked={client.sealedCheckBlocked}
                    broken={broken}
                    onRepaired={onRepaired}
                    folders={folders}
                    justSetUp={justSetUp}
                    onUndone={onUndone}
                    onInstallReopened={(rotated) => onInstallReopened(pairing.id, rotated)}
                    onDisconnected={onDisconnected}
                    hideFolders={ticked}
                  />
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rule bg-frame/40 px-3 py-2.5">
                  <p className="min-w-0 flex-1 text-small leading-[18px] text-ink-meta">
                    {t("agents.programs.external.detail", { agent: label })}
                  </p>
                  <button
                    type="button"
                    data-testid="agent-external-setup"
                    onClick={() => onSetUpExternal(client)}
                    className={buttonStyle("secondary", "sm")}
                  >
                    {t("agents.programs.external.setupButton", { agent: label })}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </SettingsRow>
  );
}

export function RefreshProgramsButton({
  refreshing,
  onRefresh,
}: {
  refreshing: boolean;
  onRefresh(): void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="agents-programs-refresh"
      disabled={refreshing}
      onClick={onRefresh}
      className="inline-flex self-end items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-small leading-[18px] text-ink-meta hover:text-ink disabled:opacity-50"
    >
      <RegenerateSmallIcon className={`size-3.5 ${refreshing ? "animate-spin" : ""}`} />
      <span>{t(refreshing ? "agents.programs.refreshing" : "agents.programs.refresh")}</span>
    </button>
  );
}

export function OwnAiProgramsSection({
  found,
  missing,
  settings,
  folders,
  repairNeeds,
  justSetUp,
  refreshing,
  canKeepKey = true,
  onSecretStorageError,
  onRefresh,
  onSettingsChange,
  onSetUpExternal,
  onRepaired,
  onUndone,
  onInstallReopened,
  onDisconnected,
}: OwnAiProgramsSectionProps) {
  const t = useT();
  const hostedEnabled = new Set(settings.hostedEnabled ?? []);
  const checksOnlySet = new Set(settings.checksOnly ?? []);
  const tickedOnly = new Set(settings.tickedOnly ?? []);

  const toggleProgram = async (clientId: AgentClientId, next: boolean) => {
    const updated = await core.setOwnAiProgram(clientId, next);
    onSettingsChange(updated);
  };

  const refresh = <RefreshProgramsButton refreshing={refreshing} onRefresh={onRefresh} />;

  return (
    <div data-testid="agents-programs" className="flex flex-col gap-5">
      {found.length === 0 ? (
        refresh
      ) : (
        <SettingsSection
          testId="agents-programs-found"
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span>{t("agents.programs.foundTitle")}</span>
              <AgentChip>
                {t(
                  found.length === 1
                    ? "agents.programs.foundCount.one"
                    : "agents.programs.foundCount.other",
                  { count: found.length },
                )}
              </AgentChip>
            </span>
          }
          action={refresh}
        >
          <SettingsGroup>
            {found.map((client) => {
              const pairing = settings.pairings.find((each) => each.client === client.id) ?? null;
              const ticked = hostedEnabled.has(client.id);
              const checksOnly = checksOnlySet.has(client.id);
              const externallyConfigured = pairing !== null && !tickedOnly.has(pairing.id);
              return (
                <FoundProgramRow
                  key={client.id}
                  client={client}
                  pairing={pairing}
                  ticked={ticked}
                  checksOnly={checksOnly}
                  externallyConfigured={externallyConfigured}
                  settings={settings}
                  folders={folders}
                  broken={pairing ? (repairNeeds?.has(pairing.id) ?? false) : false}
                  justSetUp={justSetUp}
                  canKeepKey={canKeepKey}
                  onSecretStorageError={onSecretStorageError}
                  onToggle={toggleProgram}
                  onSetUpExternal={onSetUpExternal}
                  onRepaired={onRepaired}
                  onUndone={onUndone}
                  onInstallReopened={onInstallReopened}
                  onDisconnected={onDisconnected}
                />
              );
            })}
          </SettingsGroup>
        </SettingsSection>
      )}

      {missing.length > 0 && (
        <SettingsSection
          testId="agents-programs-missing"
          title={
            <span className="flex flex-wrap items-center gap-2">
              <span>{t("agents.programs.notFoundTitle")}</span>
              <AgentChip>
                {t(
                  missing.length === 1
                    ? "agents.programs.notFoundCount.one"
                    : "agents.programs.notFoundCount.other",
                  { count: missing.length },
                )}
              </AgentChip>
            </span>
          }
        >
          <SettingsGroup>
            {missing.map((client) => {
              const label = programDisplayName(client, t);
              return (
                <SettingsRow
                  key={client.id}
                  data-testid="agent-program-missing"
                  data-client={client.id}
                  leading={<AgentMark id={client.id} name={label} />}
                  label={label}
                  detail={t("agents.programs.notFoundDetail")}
                  control={
                    client.installUrl ? (
                      <a
                        href={client.installUrl}
                        target="_blank"
                        rel="noreferrer"
                        data-testid="agent-program-install"
                        className={`${buttonStyle("secondary", "sm")} inline-flex items-center gap-1.5`}
                      >
                        <span>{t("agents.programs.installLink")}</span>
                        <OpenExternallyIcon className="size-3.5" />
                      </a>
                    ) : undefined
                  }
                />
              );
            })}
          </SettingsGroup>
        </SettingsSection>
      )}
    </div>
  );
}
