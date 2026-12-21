// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { type ReactNode, useState } from "react";
import { useT } from "../../i18n";
import { visible } from "../../visibleText";
import { ChevronRightLineIcon } from "../icons";

type State = "running" | "done" | "failed" | "stopped";

export function NativeChatToolOutput({ text, output = false }: { text: string; output?: boolean }) {
  const t = useT();
  return (
    <div className="note-column-step-detail">
      {output && <span>{t("noteColumn.step.output")}</span>}
      <pre
        className={
          output ? "note-column-step-output" : "note-column-step-output note-column-thought-body"
        }
      >
        {visible(text)}
      </pre>
    </div>
  );
}

export function NativeChatToolLine({
  kind = "tool",
  label,
  icon,
  title,
  preview,
  duration,
  state,
  detail,
  open,
  onOpenChange,
}: {
  kind?: "reasoning" | "tool";
  label: ReactNode;
  icon: ReactNode;
  /** The row's words in full, for hover: a Document's name may be cut short in the row. */
  title?: string;
  preview?: string;
  duration?: string;
  state: State;
  detail?: ReactNode;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const inner = (
    <>
      {icon}
      <span className="note-column-step-label">{label}</span>
      {preview && (
        <span className="note-column-step-preview" title={visible(preview)}>
          {visible(preview)}
        </span>
      )}
      {duration && (
        <span data-testid="note-column-step-duration" className="note-column-step-duration">
          {duration}
        </span>
      )}
    </>
  );
  const hover = title === undefined ? undefined : visible(title);
  const className = `note-column-step-row${state === "failed" ? " note-column-step-row--failed" : ""}`;
  return (
    <>
      {detail ? (
        <button
          type="button"
          className={`${className} note-column-step-toggle`}
          data-testid={`note-column-${kind}-row`}
          data-state={state}
          title={hover}
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
        >
          {inner}
          <ChevronRightLineIcon
            className={`answer-steps-icon${open ? " rotate-90" : ""}`}
            aria-hidden="true"
          />
        </button>
      ) : (
        <div
          className={className}
          data-testid={`note-column-${kind}-row`}
          data-state={state}
          title={hover}
        >
          {inner}
        </div>
      )}
      {open && detail}
    </>
  );
}

export function NativeChatToolRun({
  label,
  icon,
  title,
  preview,
  duration,
  state,
  command,
  output,
}: {
  label: ReactNode;
  icon: ReactNode;
  title?: string;
  preview?: string;
  duration?: string;
  state: State;
  command?: string;
  output?: string;
}) {
  const [open, setOpen] = useState(false);
  const rawCommand = command ? visible(command).trim() : "";
  const detail =
    rawCommand || output ? (
      <>
        {rawCommand && (
          <pre data-testid="note-column-command-code" className="note-column-command-code">
            <code>{rawCommand}</code>
          </pre>
        )}
        {output && <NativeChatToolOutput text={output} output />}
      </>
    ) : undefined;
  return (
    <NativeChatToolLine
      label={label}
      icon={icon}
      title={title}
      state={state}
      preview={preview}
      duration={duration}
      open={open}
      onOpenChange={setOpen}
      detail={detail}
    />
  );
}
