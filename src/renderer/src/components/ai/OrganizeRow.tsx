import { type CSSProperties, useId, useState } from "react";
import { useAgentAlone } from "../../agentNote";
import { core } from "../../core";
import { errorMessage } from "../../errors";
import { useT } from "../../i18n";
import { useOwnAiOnly } from "../../ownAiPanel";
import { useSettingsTarget } from "../../settingsTarget";
import { ProblemLine } from "../ProblemLine";
import type { useSorting } from "../providers/SortingChoice";
import { SettingsRow, SettingsSwitch } from "../settings/SettingsGroup";
import { useTaggingService } from "../useTaggingService";
import { useSortingPicker } from "./SortingPicker";

const TAGGING = ["tagging"] as const;

/**
 * Settings › AI › Organize and Tags: the one model for Organize, Tags and meeting hints, among
 * those already set up, and reading scans as page images under it.
 */
export function OrganizeRows({
  id,
  sorting,
}: {
  id: string;
  /** The page's one read of what can sort (`useSorting`), which Accounts and keys reads too. */
  sorting: ReturnType<typeof useSorting>;
}) {
  const t = useT();
  const { current, read, library } = sorting;
  const agentAlone = useAgentAlone();
  const ownAiOnly = useOwnAiOnly() === true;
  // Their AI suggests Folders and Tags when asked: with no model chosen, that is what the job
  // uses, so the row names it rather than a model it lacks (#3764).
  const picker = useSortingPicker(
    id,
    sorting,
    agentAlone || ownAiOnly ? t("ai.jobs.organize.yourAi") : undefined,
  );

  const failed = picker.failed;
  const optionsShown = library !== null && !failed && current !== null && !current.unresolved;
  const reached = useSettingsTarget<HTMLDivElement>(TAGGING, true, () =>
    document.getElementById(id)?.focus(),
  );
  const hints = current && !current.unresolved ? current.decisionModel : null;
  return (
    <>
      <SettingsRow
        ref={reached}
        data-testid="model-default-row-sorting"
        data-read-host
        label={t("ai.jobs.organize")}
        htmlFor={failed ? undefined : id}
        detail={
          agentAlone && read.state === "ready" && !current && !library?.organizeFrozen
            ? t("ai.jobs.organize.agent")
            : hints !== null && (
                <span data-testid="ai-organize-hints">
                  {t(hints ? "ai.jobs.organize.hints" : "ai.jobs.organize.noHints")}
                </span>
              )
        }
        control={picker.control}
      >
        {picker.below}
      </SettingsRow>
      {optionsShown && <PageImagesRow />}
    </>
  );
}

/** An option sits under its job's row, its words and the hairline above it indented past the row's. */
const optionRow = {
  className: "pl-6",
  style: { "--row-inset": "40px" } as CSSProperties,
};

/**
 * Reading a scan with no text sends its first pages as pictures to the service that reads images
 * for Organize: its own switch, per service (ADR-0022), shown while that service is a cloud one.
 */
function PageImagesRow() {
  const t = useT();
  const id = useId();
  const reader = useTaggingService("scan-images", true);
  const [problem, setProblem] = useState<string | null>(null);
  if (reader.route.where !== "cloud" || !reader.known) return null;
  const service = reader.route.service;
  const set = async (on: boolean) => {
    setProblem(null);
    try {
      if (on) await core.allowDataFlow("scan-images", service.id);
      else await core.revokeConsent("scan-images", service.id);
    } catch (failure) {
      setProblem(errorMessage(failure, t));
    }
  };
  const switchId = `${id}-switch`;
  return (
    <SettingsRow
      {...optionRow}
      data-testid="ai-organize-page-images"
      label={t("ai.organize.pageImages")}
      htmlFor={switchId}
      detail={t("ai.organize.pageImages.line", { service: service.name })}
      control={
        <SettingsSwitch
          id={switchId}
          testId="ai-organize-page-images-switch"
          checked={reader.allowed === true}
          onChange={(on) => void set(on)}
        />
      }
    >
      {problem && <ProblemLine>{problem}</ProblemLine>}
    </SettingsRow>
  );
}
