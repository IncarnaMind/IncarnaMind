import { useCallback, useId } from "react";
import type {
  ChatModelGroup,
  ChatProvider,
  CheckDecisionStatus,
  RerankSettings,
} from "../../../../core/api";
import {
  focusClaudeCodeInstallOffer,
  useClaudeCodeInstallAvailability,
} from "../../claudeCodeInstall";
import { useT } from "../../i18n";
import type { SettingsTarget } from "../../settingsPages";
import { useSettingsTarget } from "../../settingsTarget";
import { useAppStore } from "../../store";
import type { ServicesView } from "../../transcriptionServices";
import { TranscriptionRouteSelect } from "../meetings/TranscriptionRouteSelect";
import { TranscriptionRouteConsent } from "../meetings/TranscriptionSettings";
import { useTranscriptionSetUp } from "../meetings/TranscriptionSetUp";
import { ModelHealthLine, useModelHealthFailure } from "../providers/ModelHealthLine";
import { SettingsGroup, SettingsRow, SettingsSection } from "../settings/SettingsGroup";
import { SettingSaveProblem, useSettingSave } from "../settings/useSettingSave";
import { CheckDecisionRow } from "./CheckDecisionRow";
import { CheckWritesRow } from "./CheckWritesRow";
import { DocumentSearchRows } from "./DocumentSearchRows";
import { OlderNoteModelsLine } from "./OlderNoteModelsLine";
import { popUpWidth, RoleSelect } from "./RoleSelect";

/**
 * Settings › AI › What each job uses: one row and one picker per job, and no other place chooses
 * it. `services`, `rerank` and `checkDecision`: the page's one read of each. With no model set up
 * (`noModel`), only the jobs that run without one are listed: checking what the User's own AI
 * writes, meeting transcription and Document search.
 */
export function JobsSection({
  groups,
  providers,
  services,
  rerank,
  onRerank,
  checkDecision,
  noModel,
}: {
  groups: readonly ChatModelGroup[];
  providers: readonly ChatProvider[];
  services: ServicesView;
  rerank: RerankSettings | null;
  onRerank(rerank: RerankSettings): void;
  checkDecision: CheckDecisionStatus | null;
  noModel: boolean;
}) {
  const t = useT();
  const id = useId();
  const health = useModelHealthFailure();
  const installAvailability = useClaudeCodeInstallAvailability();
  const reached = useSettingsTarget<HTMLElement>(MODEL, !noModel, () =>
    queueMicrotask(() => document.getElementById(`${id}-answers`)?.focus({ preventScroll: true })),
  );
  return (
    <SettingsSection ref={reached} title={t("ai.jobs.title")} testId="ai-jobs">
      <SettingsGroup>
        {noModel && installAvailability?.supported && !installAvailability.cliAgentPresent && (
          <SettingsRow
            data-testid="ai-jobs-background-checks"
            label={t("agents.install.jobs.title")}
            detail={t("agents.install.jobs.detail")}
            control={
              <button
                type="button"
                data-testid="ai-jobs-install-claude-code"
                onClick={focusClaudeCodeInstallOffer}
                className="rounded-sm text-ui text-accent-strong underline-offset-2 hover:underline focus-visible:outline-offset-0"
              >
                {t("agents.install.action")}
              </button>
            }
          />
        )}
        {!noModel && (
          <>
            <ModelRow
              id={`${id}-answers`}
              label={t("ai.jobs.answers")}
              line={t("ai.jobs.answers.line")}
              tip={t("ai.jobs.answers.tip")}
              groups={groups}
              providers={providers}
            >
              {health && <ModelHealthLine />}
              <OlderNoteModelsLine providers={providers} hasSibling={Boolean(health)} />
            </ModelRow>
            {checkDecision && <CheckDecisionRow id={`${id}-checks`} status={checkDecision} />}
          </>
        )}
        <CheckWritesRow />
        <TranscriptionRow id={`${id}-meetings`} services={services} />
        <DocumentSearchRows
          id={`${id}-search`}
          providers={providers}
          rerank={rerank}
          setRerank={onRerank}
        />
      </SettingsGroup>
    </SettingsSection>
  );
}

const MODEL: readonly SettingsTarget[] = ["model"];
const ANSWERS: readonly SettingsTarget[] = ["chat-model"];

function ModelRow({
  id,
  label,
  line,
  tip,
  groups,
  providers,
  children,
}: {
  id: string;
  label: string;
  line: string;
  tip?: string;
  groups: readonly ChatModelGroup[];
  providers: readonly ChatProvider[];
  children?: React.ReactNode;
}) {
  const { failed, save } = useSettingSave();
  const focusPicker = useCallback(() => document.getElementById(id)?.focus(), [id]);
  const reached = useSettingsTarget<HTMLDivElement>(ANSWERS, true, focusPicker);
  return (
    <SettingsRow
      ref={reached}
      data-testid="model-default-row-chatModel"
      label={label}
      htmlFor={id}
      detail={line}
      detailId={`${id}-line`}
      tip={tip}
      tipId={`${id}-tip`}
      control={
        <RoleSelect
          id={id}
          groups={groups}
          providers={providers}
          describedBy={tip === undefined ? `${id}-line` : `${id}-line ${id}-tip`}
          onSave={save}
        />
      }
    >
      {children}
      <SettingSaveProblem failed={failed} setting={label} />
    </SettingsRow>
  );
}

const TRANSCRIPTION: readonly SettingsTarget[] = ["transcription"];

/** Where meetings are transcribed, with "Set up another transcription service" at its picker's foot. */
function TranscriptionRow({ id, services }: { id: string; services: ServicesView }) {
  const t = useT();
  const localOnly = useAppStore((state) => state.embedding?.localOnly === true);
  const { failed, save } = useSettingSave();
  const setUp = useTranscriptionSetUp(id, services);
  const reached = useSettingsTarget<HTMLDivElement>(TRANSCRIPTION, true, () =>
    document.getElementById(id)?.focus(),
  );
  return (
    <SettingsRow
      ref={reached}
      data-testid="model-default-row-transcription"
      data-read-host
      label={t("ai.jobs.transcription")}
      htmlFor={id}
      detail={
        <>
          <span className="block">{t("ai.jobs.transcription.line")}</span>
          {/* What a cloud service would get, before it is chosen; where the audio goes once it is. */}
          <TranscriptionRouteConsent read={services} />
        </>
      }
      control={
        <TranscriptionRouteSelect
          id={id}
          popUp
          grouped
          className={popUpWidth}
          localOnly={localOnly}
          read={services}
          setUp={setUp.rows}
          onAddKey={() => useAppStore.getState().openSettings("ai", "add-provider")}
          onChosen={setUp.onChosen}
          onSave={save}
        />
      }
    >
      {setUp.panel}
      <SettingSaveProblem failed={failed} setting={t("ai.jobs.transcription")} />
    </SettingsRow>
  );
}
