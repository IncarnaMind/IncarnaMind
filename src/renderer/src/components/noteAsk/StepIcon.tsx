import { useT } from "../../i18n";
import {
  BookLineIcon,
  DocumentLineIcon,
  FolderLineIcon,
  PencilLineIcon,
  ScriptIcon,
  SearchLineIcon,
  SparkLineIcon,
} from "../icons";
import { ProblemMark } from "../ProblemLine";

export type StepStatus = "running" | "stopped" | "failed";
export type StepIconKind =
  | "read"
  | "search"
  | "list"
  | "changed"
  | "command"
  | "file"
  | "thought"
  | StepStatus;

const KINDS = {
  read: <BookLineIcon />,
  search: <SearchLineIcon />,
  list: <FolderLineIcon />,
  changed: <PencilLineIcon />,
  command: <ScriptIcon />,
  file: <DocumentLineIcon kind="text" />,
  thought: <SparkLineIcon />,
};

/**
 * The one mark a step row carries, in a fixed column so every row's words start at the same left
 * edge: the kind of step, or in its place that it is running, was stopped or failed.
 */
export function StepIcon({ kind }: { kind: StepIconKind }) {
  const t = useT();
  if (kind !== "running" && kind !== "stopped" && kind !== "failed") {
    return (
      <span aria-hidden="true" data-step-icon={kind} className="note-column-step-icon">
        {KINDS[kind]}
      </span>
    );
  }
  const status = t(`noteColumn.step.${kind}`);
  return (
    <span
      role="img"
      aria-label={status}
      title={status}
      data-step-icon={kind}
      className="note-column-step-icon"
    >
      {kind === "failed" ? (
        <ProblemMark className="" />
      ) : kind === "stopped" ? (
        <span aria-hidden="true" className="note-column-step-stop" />
      ) : (
        <span aria-hidden="true" className="note-ask-dots">
          <span />
          <span />
          <span />
        </span>
      )}
    </span>
  );
}
