import { useState } from "react";
import type { AgentToolName, NoteStep } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { countUniqueReads, noteReadText } from "../../../../shared/noteRead";
import { useT } from "../../i18n";
import { visible } from "../../visibleText";
import { ChevronRightLineIcon } from "../icons";
import { checkStepStatus, checkStepText } from "./checkStepText";
import { type GroupedDocumentRead, type GroupedStepRow, isFailedStep } from "./groupNoteSteps";
import { NativeChatReasoningRow } from "./NativeChatReasoningRow";
import { NativeChatToolOutput, NativeChatToolRun } from "./NativeChatToolRun";
import { ReadLabel } from "./NoteReadLabel";
import { OwnStepText } from "./OwnAsk";
import {
  AGENT_DOING,
  AGENT_STARTED,
  doneCallText,
  failedCallText,
  ownToolText,
} from "./ownAskWords";
import { StepIcon, type StepIconKind, type StepStatus } from "./StepIcon";
import { formatStepDuration, stepDurationOf, sumReadDurationMs } from "./stepDuration";

type Translate = ReturnType<typeof useT>;

const CHANGED_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "propose_changes",
  "create_mind",
  "propose_sorting",
  "propose_deck_changes",
]);

const FILE_OR_PAGE_TOOLS: ReadonlySet<AgentToolName> = new Set([
  "save_as_word",
  "hand_over_file",
  "publish_canvas",
  "update_canvas",
  "read_canvas",
  "read_deck",
]);

const COMMAND_TOOLS: ReadonlySet<AgentToolName> = new Set(["run_analysis", "calculate"]);

/** What a row's mark says instead of the step's kind. A step not run says so in its words. */
function stepStatus(step: NoteStep, going: boolean): StepStatus | undefined {
  if (step.kind !== "call" && step.kind !== "own" && step.kind !== "libraryIndex") return undefined;
  if (step.kind === "call" && step.check) return checkStepStatus(step.check);
  if (step.going) return "running";
  if (!going && isFailedStep(step)) return "failed";
  if (step.stopped || (step.kind === "own" && step.by === "stopped")) return "stopped";
  return undefined;
}

function stepIconKind(step: NoteStep): StepIconKind {
  if (step.kind === "libraryIndex") return "list";
  if (step.kind === "own") {
    if (step.action.kind === "change" || step.action.kind === "write") return "changed";
    if (step.action.kind === "find" || step.action.kind === "search") return "search";
    if (step.action.kind === "list") return "list";
    if (step.action.kind === "read") return "read";
    if (step.action.kind === "web") return "file";
    return "command";
  }
  if (step.kind === "call") {
    if (step.tool === "search") return "search";
    if (step.tool === "list_sorting" || step.tool === "list_minds") return "list";
    if (CHANGED_TOOLS.has(step.tool)) return "changed";
    if (FILE_OR_PAGE_TOOLS.has(step.tool)) return "file";
    if (COMMAND_TOOLS.has(step.tool)) return "command";
  }
  return "read";
}

/** A step's output, when it says more than its row already does. */
function moreThanRow(step: Extract<NoteStep, { kind: "own" }>): string | undefined {
  const output = step.output?.trim();
  return output && output !== step.action.value.trim() ? step.output : undefined;
}

/**
 * AI-supplied purpose for a command, sanitized onto one plain line: control and direction-changing
 * characters are made visible, line breaks and tabs collapse to spaces, empty if none.
 */
export function commandPurpose(description: string | undefined): string {
  if (!description) return "";
  const oneLine = description.replace(/\r\n?|\n|\t/g, " ");
  return visible(oneLine).replace(/ {2,}/g, " ").trim();
}

export interface CommandStepParts {
  /** Primary text (takes the ellipsis when narrow; state comes first when not run or failed). */
  label: string;
  /** Trailing " · <by>" marker that never shrinks, so how a command came to run always shows. */
  suffix?: string;
}

/**
 * Plain localized parts for a command step row (#3940): uses the AI's purpose when given, falls
 * back to "Ran a command" otherwise, puts not-run/failed state first, and never prints raw shell.
 */
export function commandStepParts(
  step: Extract<NoteStep, { kind: "own" }>,
  going: boolean,
  t: Translate,
): CommandStepParts {
  if (going || step.going) return { label: t("noteAsk.doing.own.command") };
  const purpose = commandPurpose(step.action.description);
  if (step.by === "deny") {
    return {
      label: purpose
        ? t("noteColumn.command.deniedWith", { purpose })
        : t("noteColumn.command.denied"),
    };
  }
  if (step.by === "stopped") {
    return {
      label: purpose
        ? t("noteColumn.command.stoppedWith", { purpose })
        : t("noteColumn.command.stopped"),
    };
  }
  if (step.by === "closed") {
    return {
      label: purpose
        ? t("noteColumn.command.closedWith", { purpose })
        : t("noteColumn.command.closed"),
    };
  }
  if (step.by === "refused") {
    return {
      label: purpose
        ? t("noteColumn.command.refusedWith", { purpose })
        : t("noteColumn.command.refused"),
    };
  }
  const marked = (label: string): CommandStepParts =>
    step.by === undefined
      ? { label }
      : { label, suffix: ` · ${t(`ownAsk.by.${step.by}` as MessageKey)}` };
  // Cut off while it ran: its mark says so, and nothing says whether it finished.
  if (step.stopped) return marked(purpose || t("noteAsk.doing.own.command"));
  if (isFailedStep(step)) {
    return marked(
      purpose ? t("noteColumn.command.failedWith", { purpose }) : t("noteColumn.command.failed"),
    );
  }
  return marked(purpose || t("noteColumn.command.ran"));
}

/** Full plain localized label for a command step row (#3940). */
export function commandStepLabel(
  step: Extract<NoteStep, { kind: "own" }>,
  going: boolean,
  t: Translate,
): string {
  const parts = commandStepParts(step, going, t);
  return parts.suffix ? `${parts.label}${parts.suffix}` : parts.label;
}

/** Plain localized text for a non-command step row. */
export function stepText(step: NoteStep, t: Translate, going: boolean): string {
  if (step.kind === "reasoning") return t("noteAsk.pill.thinking");
  if (step.kind === "said") return going ? t("noteAsk.doing.reply") : "";
  if (step.kind === "libraryIndex") {
    if (!going && step.done === false) return t("noteColumn.failed.libraryIndex");
    return t(going ? "noteAsk.doing.libraryIndex" : "noteAsk.did.libraryIndex");
  }
  if (step.kind === "own") {
    if (step.action.kind === "command") return commandStepLabel(step, going, t);
    if (step.action.kind !== "other" || step.by !== undefined) return step.action.value;
    return ownToolText(step.action.value, going, step.failed === true, t);
  }
  if (step.check) return checkStepText(step.check, t);
  if (!going && step.done === false) {
    const label = failedCallText(step.tool, step.summary, t);
    return step.writeProblem
      ? t("noteColumn.writeProblem", {
          label,
          reason: t(`noteColumn.writeProblem.${step.writeProblem}`),
        })
      : label;
  }
  if (step.tool === "read_passages" && step.readBatch) {
    return noteReadText(step.readBatch, going ? "doing" : "did", t);
  }
  if (!going) {
    if (step.stillStarting) return t("noteColumn.analysis.stillStarting");
    if (step.pythonBusy) return t("noteColumn.analysis.busy");
    return doneCallText(step.tool, step.summary, t);
  }
  if (step.tool === "run_analysis" && step.startingPython) return t("noteAsk.doing.startingPython");
  const started = step.summary === "" ? AGENT_STARTED[step.tool] : undefined;
  if (started) return t(started);
  return t(AGENT_DOING[step.tool], { summary: step.summary, agent: "" });
}

/** A command row: plain words on one line, with the raw command verbatim behind a press (#3940). */
function CommandStepRow({
  step,
  going,
  ownNotice,
}: {
  step: Extract<NoteStep, { kind: "own" }>;
  going: boolean;
  ownNotice?: string;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const status = stepStatus(step, going);
  const parts = commandStepParts(step, going, t);
  const fullLabel = parts.suffix ? `${parts.label}${parts.suffix}` : parts.label;
  const command = visible(step.action.value);
  const preview = step.going ? commandPurpose(step.action.description) : "";
  const duration = stepDurationOf(step, going, t);
  const iconKind: StepIconKind = status ?? "command";
  if (command === "") {
    return (
      <div
        data-testid="own-step"
        data-by={step.by}
        data-kind="command"
        title={fullLabel}
        className={`note-column-step-row${status === "failed" ? " note-column-step-row--failed" : ""}`}
      >
        <StepIcon kind={iconKind} />
        <span className="note-column-step-label">{parts.label}</span>
        {parts.suffix && <span className="note-column-step-suffix">{parts.suffix}</span>}
        {duration && (
          <span data-testid="note-column-step-duration" className="note-column-step-duration">
            {duration}
          </span>
        )}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        data-testid="own-step"
        data-by={step.by}
        data-kind="command"
        aria-expanded={expanded}
        title={fullLabel}
        onClick={() => setExpanded((was) => !was)}
        className={`note-column-step-row note-column-step-toggle${
          status === "failed" ? " note-column-step-row--failed" : ""
        }`}
      >
        <StepIcon kind={iconKind} />
        <span className="note-column-step-label">{parts.label}</span>
        {parts.suffix && <span className="note-column-step-suffix">{parts.suffix}</span>}
        {preview && <span className="note-column-step-preview">{preview}</span>}
        {duration && (
          <span data-testid="note-column-step-duration" className="note-column-step-duration">
            {duration}
          </span>
        )}
        <ChevronRightLineIcon
          className={`answer-steps-icon ${expanded ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <>
          <pre data-testid="note-column-command-code" className="note-column-command-code">
            <code>{command}</code>
          </pre>
          {step.output && <NativeChatToolOutput text={step.output} output />}
          {ownNotice && (
            <p data-testid="own-first" className="note-column-command-notice">
              {ownNotice}
            </p>
          )}
        </>
      )}
    </>
  );
}

/** One step row inside a step list, with a fixed icon column and the full label on hover. */
export function StepLine({
  step,
  going,
  ownNotice,
}: {
  step: NoteStep;
  going: boolean;
  ownNotice?: string;
}) {
  const t = useT();
  if (step.kind === "reasoning") return <NativeChatReasoningRow step={step} />;
  if (step.kind === "own" && step.action.kind === "command") {
    return <CommandStepRow step={step} going={going} ownNotice={ownNotice} />;
  }
  const status = stepStatus(step, going);
  const failed = status === "failed";
  const state = status ?? "done";
  const duration = stepDurationOf(step, going, t);
  const icon = <StepIcon kind={status ?? stepIconKind(step)} />;
  if (step.kind === "own" && (step.action.kind !== "other" || step.by !== undefined)) {
    return (
      <NativeChatToolRun
        icon={icon}
        label={
          <OwnStepText
            action={step.action}
            by={step.by}
            going={going || step.going || step.stopped}
            failed={failed}
            className="note-column-step-label"
          />
        }
        duration={duration}
        state={state}
        command={step.action.library ? (step.action.command ?? step.action.value) : undefined}
        output={moreThanRow(step)}
      />
    );
  }
  const text = stepText(step, t, going || state === "running" || state === "stopped");
  const problem = failed && step.kind === "call" && (step.writeProblem || step.check);
  const readBatch =
    step.kind === "call" && !failed && step.tool === "read_passages" ? step.readBatch : undefined;
  const label = readBatch ? (
    <ReadLabel batch={readBatch} kind={state === "done" ? "did" : "doing"} />
  ) : problem ? (
    <span className="note-column-step-label--problem">{text}</span>
  ) : (
    text
  );
  return (
    <NativeChatToolRun
      icon={icon}
      title={text}
      label={label}
      preview={step.kind === "own" && step.action.kind === "other" ? step.action.value : undefined}
      duration={duration}
      state={state}
      output={step.kind === "own" ? moreThanRow(step) : undefined}
    />
  );
}

/** A run of two or more Document reads, collapsed to one count row that opens to each name (#3940). */
function ReadGroupRow({ documents }: { documents: readonly GroupedDocumentRead[] }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const count = countUniqueReads(documents);
  const label = count === 1 ? t("noteColumn.readDocs.one") : t("noteColumn.readDocs", { count });
  const duration = formatStepDuration(sumReadDurationMs(documents), t);
  return (
    <li className="note-column-step-item">
      <button
        type="button"
        data-testid="note-column-reads-toggle"
        aria-expanded={expanded}
        title={label}
        onClick={() => setExpanded((was) => !was)}
        className="note-column-step-row note-column-step-toggle"
      >
        <StepIcon kind="read" />
        <span className="note-column-step-label">{label}</span>
        {duration && (
          <span data-testid="note-column-step-duration" className="note-column-step-duration">
            {duration}
          </span>
        )}
        <ChevronRightLineIcon
          className={`answer-steps-icon ${expanded ? "rotate-90" : ""}`}
          aria-hidden="true"
        />
      </button>
      {expanded && (
        <ul data-testid="note-column-reads-list" className="note-column-reads-list">
          {documents.map((doc) => {
            const label = doc.readBatch
              ? noteReadText(doc.readBatch, "item", t)
              : doc.summary || t("noteColumn.readDoc.any");
            return (
              <li
                key={doc.key}
                data-testid="note-column-read-doc"
                title={doc.readBatch || doc.summary ? label : undefined}
                className="note-column-read-doc"
              >
                {doc.readBatch ? <ReadLabel batch={doc.readBatch} kind="item" /> : label}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

const isUnaskedOwnRow = (row: GroupedStepRow) =>
  row.kind === "step" && row.step.kind === "own" && row.step.by === undefined;

const isUnaskedOpenableCommand = (row: GroupedStepRow) =>
  isUnaskedOwnRow(row) &&
  row.kind === "step" &&
  row.step.kind === "own" &&
  row.step.action.kind === "command" &&
  visible(row.step.action.value) !== "";

/** The grouped steps shared by the live working line and the finished turn (#3940). */
export function GroupedStepsList({
  rows,
  showOwnNotice,
  agent,
}: {
  rows: readonly GroupedStepRow[];
  showOwnNotice?: boolean;
  agent: string;
}) {
  const t = useT();
  const hasUnaskedOwn = showOwnNotice === true && rows.some(isUnaskedOwnRow);
  const hasUnaskedCommand = hasUnaskedOwn && rows.some(isUnaskedOpenableCommand);
  const ownNoticeText = hasUnaskedOwn ? t("ownAsk.first", { agent }) : undefined;
  return (
    <ol data-testid="note-column-steps-list" className="note-column-list">
      {rows.map((row, index) => {
        if (row.kind === "reads") {
          const [only] = row.documents;
          if (row.documents.length === 1 && only) {
            const label = only.readBatch
              ? noteReadText(only.readBatch, "did", t)
              : only.summary !== ""
                ? t("noteAsk.did.read_passages", { summary: only.summary })
                : t("noteColumn.readDoc.any");
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
              <li key={index} className="note-column-step-item">
                <NativeChatToolRun
                  icon={<StepIcon kind="read" />}
                  title={label}
                  label={only.readBatch ? <ReadLabel batch={only.readBatch} kind="did" /> : label}
                  duration={formatStepDuration(only.durationMs, t)}
                  state="done"
                />
              </li>
            );
          }
          // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
          return <ReadGroupRow key={index} documents={row.documents} />;
        }
        const rowNotice =
          hasUnaskedCommand && row.step.kind === "own" && row.step.by === undefined
            ? ownNoticeText
            : undefined;
        return (
          <li
            key={
              (row.step.kind === "reasoning" || row.step.kind === "call") && row.step.id
                ? `${row.step.kind}:${row.step.id}`
                : index
            }
            className="note-column-step-item"
          >
            <StepLine step={row.step} going={false} ownNotice={rowNotice} />
          </li>
        );
      })}
      {hasUnaskedOwn && !hasUnaskedCommand && ownNoticeText && (
        <li className="note-column-step-item">
          <p data-testid="own-first" className="note-column-own-footer">
            {ownNoticeText}
          </p>
        </li>
      )}
    </ol>
  );
}

/** Failed steps kept visible under the collapsed "Worked for Ns" line or a stopped turn (#3940). */
export function FailedStepsList({ steps }: { steps: readonly NoteStep[] }) {
  if (steps.length === 0) return null;
  return (
    <ol data-testid="note-column-failed-steps" className="note-column-failed-list">
      {steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: steps never reorder
        <li key={index} className="note-column-step-item">
          <StepLine step={step} going={false} />
        </li>
      ))}
    </ol>
  );
}
