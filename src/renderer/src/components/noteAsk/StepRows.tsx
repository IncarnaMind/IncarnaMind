import { useState } from "react";
import type { AgentToolName, NoteReadBatch, NoteStep } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import {
  countUniqueReads,
  type NoteReadKind,
  noteReadSegments,
  noteReadText,
} from "../../../../shared/noteRead";
import { useT } from "../../i18n";
import { visible } from "../../visibleText";
import {
  BookLineIcon,
  ChevronRightLineIcon,
  DocumentLineIcon,
  PencilLineIcon,
  ScriptIcon,
} from "../icons";
import { ProblemMark } from "../ProblemLine";
import { type GroupedDocumentRead, type GroupedStepRow, isFailedStep } from "./groupNoteSteps";
import { NativeChatReasoningRow } from "./NativeChatReasoningRow";
import { NativeChatToolOutput, NativeChatToolRun } from "./NativeChatToolRun";
import { OwnStepText } from "./OwnAsk";
import {
  AGENT_DOING,
  AGENT_STARTED,
  doneCallText,
  failedCallText,
  ownToolText,
} from "./ownAskWords";

type Translate = ReturnType<typeof useT>;

export type StepIconKind = "read" | "changed" | "command" | "file" | "failed";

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

/** Which fixed-column icon a step carries: read, changed, command, file or page, or could not. */
export function stepIconKind(step: NoteStep, going: boolean): StepIconKind {
  if (!going && isFailedStep(step)) return "failed";
  if (step.kind === "own") {
    if (step.action.kind === "change" || step.action.kind === "write") return "changed";
    if (step.action.kind === "read" || step.action.kind === "search") return "read";
    if (step.action.kind === "web") return "file";
    return "command";
  }
  if (step.kind === "call") {
    if (CHANGED_TOOLS.has(step.tool)) return "changed";
    if (FILE_OR_PAGE_TOOLS.has(step.tool)) return "file";
    if (COMMAND_TOOLS.has(step.tool)) return "command";
  }
  return "read";
}

/** One small icon in a fixed column so every step row's words start at the same left edge. */
export function StepIcon({ kind }: { kind: StepIconKind }) {
  return (
    <span aria-hidden="true" data-step-icon={kind} className="note-column-step-icon">
      {kind === "failed" ? (
        <ProblemMark className="" />
      ) : kind === "changed" ? (
        <PencilLineIcon />
      ) : kind === "command" ? (
        <ScriptIcon />
      ) : kind === "file" ? (
        <DocumentLineIcon kind="text" />
      ) : (
        <BookLineIcon />
      )}
    </span>
  );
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
  if (step.by === "stopped" || step.stopped) {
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
  if (isFailedStep(step)) {
    return {
      label: purpose
        ? t("noteColumn.command.failedWith", { purpose })
        : t("noteColumn.command.failed"),
    };
  }
  const label = purpose || t("noteColumn.command.ran");
  if (step.by !== undefined) {
    return { label, suffix: ` · ${t(`ownAsk.by.${step.by}` as MessageKey)}` };
  }
  return { label };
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

/** Renders a bounded read label so Document and Folder names shorten with an ellipsis while counts stay visible. */
export function ReadLabel({
  batch,
  kind,
  className,
  testId,
}: {
  batch: NoteReadBatch;
  kind: NoteReadKind;
  className?: string;
  testId?: string;
}) {
  const t = useT();
  const segments = noteReadSegments(batch, kind, t);
  return (
    <span
      data-testid={testId}
      className={className ? `${className} note-read-parts` : "note-read-parts"}
    >
      {segments.map((segment, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: static segments of one label
          key={index}
          className={segment.clip ? "note-read-name" : "note-read-fixed"}
        >
          {segment.text}
        </span>
      ))}
    </span>
  );
}

/** Plain localized text for a non-command step row. */
export function stepText(step: NoteStep, t: Translate, going: boolean): string {
  if (step.kind === "reasoning") return t("noteAsk.pill.thinking");
  if (step.kind === "said") return going ? t("noteAsk.doing.reply") : "";
  if (step.kind === "own") {
    if (step.action.kind === "command") return commandStepLabel(step, going, t);
    if (step.action.kind !== "other" || step.by !== undefined) return step.action.value;
    return ownToolText(step.action.value, going, step.failed === true, t);
  }
  if (!going && step.done === false) {
    return failedCallText(step.tool, step.summary, t);
  }
  if (step.tool === "read_passages" && step.readBatch) {
    return noteReadText(step.readBatch, going ? "doing" : "did", t);
  }
  if (!going) return doneCallText(step.tool, step.summary, t);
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
  const failed = !going && isFailedStep(step);
  const parts = commandStepParts(step, going, t);
  const fullLabel = parts.suffix ? `${parts.label}${parts.suffix}` : parts.label;
  const command = visible(step.action.value);
  const preview = step.going
    ? commandPurpose(step.action.description) || command.replace(/\s+/g, " ").slice(0, 160)
    : "";
  const iconKind: StepIconKind = failed ? "failed" : "command";
  if (command === "") {
    return (
      <div
        data-testid="own-step"
        data-by={step.by}
        data-kind="command"
        title={fullLabel}
        className={`note-column-step-row${failed ? " note-column-step-row--failed" : ""}`}
      >
        <StepIcon kind={iconKind} />
        <span className="note-column-step-label">{parts.label}</span>
        {parts.suffix && <span className="note-column-step-suffix">{parts.suffix}</span>}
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
          failed ? " note-column-step-row--failed" : ""
        }`}
      >
        <StepIcon kind={iconKind} />
        <span className="note-column-step-label">{parts.label}</span>
        {parts.suffix && <span className="note-column-step-suffix">{parts.suffix}</span>}
        {preview && <span className="note-column-step-preview">{preview}</span>}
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

/** One step row inside a step list: fixed icon column, one non-wrapping line, tooltip on full text. */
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
  const failed = !going && isFailedStep(step);
  const iconKind = stepIconKind(step, going);
  const state =
    (step.kind === "own" || step.kind === "call") && step.going
      ? "running"
      : failed
        ? "failed"
        : ((step.kind === "call" || step.kind === "own") && step.stopped) ||
            (step.kind === "own" &&
              (step.by === "stopped" ||
                step.by === "closed" ||
                step.by === "deny" ||
                step.by === "refused"))
          ? "stopped"
          : "done";
  if (step.kind === "own" && (step.action.kind !== "other" || step.by !== undefined)) {
    return (
      <NativeChatToolRun
        icon={<StepIcon kind={iconKind} />}
        label={
          <OwnStepText
            action={step.action}
            by={step.by}
            going={going || step.going}
            className="note-column-step-label"
          />
        }
        state={state}
        output={step.output}
      />
    );
  }
  const text = stepText(step, t, going || state === "running" || state === "stopped");
  const readBatch =
    step.kind === "call" && !failed && step.tool === "read_passages" ? step.readBatch : undefined;
  const inputLength = step.kind === "call" ? step.inputLength : undefined;
  const preview =
    state === "running" && inputLength
      ? t("noteColumn.step.input", { count: inputLength })
      : step.kind === "own" && step.action.kind === "other"
        ? step.action.value
        : undefined;
  return (
    <NativeChatToolRun
      icon={<StepIcon kind={iconKind} />}
      label={
        readBatch ? <ReadLabel batch={readBatch} kind={state === "done" ? "did" : "doing"} /> : text
      }
      preview={preview}
      state={state}
      output={step.kind === "call" || step.kind === "own" ? step.output : undefined}
    />
  );
}

/** A run of two or more Document reads, collapsed to one count row that opens to each name (#3940). */
function ReadGroupRow({ documents }: { documents: readonly GroupedDocumentRead[] }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const count = countUniqueReads(documents);
  const label = count === 1 ? t("noteColumn.readDocs.one") : t("noteColumn.readDocs", { count });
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
                {doc.output ? (
                  <NativeChatToolRun
                    label={doc.readBatch ? <ReadLabel batch={doc.readBatch} kind="item" /> : label}
                    icon={<StepIcon kind="read" />}
                    state="done"
                    output={doc.output}
                  />
                ) : doc.readBatch ? (
                  <ReadLabel batch={doc.readBatch} kind="item" />
                ) : (
                  label
                )}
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
  row.kind === "step" &&
  row.step.kind === "own" &&
  row.step.by === undefined &&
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
                  label={only.readBatch ? <ReadLabel batch={only.readBatch} kind="did" /> : label}
                  state="done"
                  output={only.output}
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
          // biome-ignore lint/suspicious/noArrayIndexKey: grouped rows append in order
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
