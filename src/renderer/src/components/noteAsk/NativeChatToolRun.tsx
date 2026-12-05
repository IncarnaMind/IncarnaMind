// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { type ReactNode, useState } from "react";
import { useT } from "../../i18n";
import { visible } from "../../visibleText";
import { CheckLineIcon, ChevronRightLineIcon, StopLineIcon } from "../icons";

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
  preview,
  state,
  detail,
  open,
  onOpenChange,
}: {
  kind?: "reasoning" | "tool";
  label: ReactNode;
  icon: ReactNode;
  preview?: string;
  state: State;
  detail?: ReactNode;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  const t = useT();
  const status = kind === "reasoning" || state === "failed" ? null : t(`noteColumn.step.${state}`);
  const inner = (
    <>
      {icon}
      <span className="note-column-step-label">{label}</span>
      {preview && (
        <span className="note-column-step-preview" title={visible(preview)}>
          {visible(preview)}
        </span>
      )}
      {status && (
        <span className="note-column-step-state" role="img" aria-label={status} title={status}>
          {state === "running" ? (
            <span aria-hidden="true" className="note-ask-dots">
              <span />
              <span />
              <span />
            </span>
          ) : state === "stopped" ? (
            <StopLineIcon aria-hidden="true" />
          ) : (
            <CheckLineIcon aria-hidden="true" />
          )}
        </span>
      )}
    </>
  );
  const title = typeof label === "string" ? visible(label) : undefined;
  const className = `note-column-step-row note-column-activity-row${state === "failed" ? " note-column-step-row--failed" : ""}`;
  return (
    <>
      {detail ? (
        <button
          type="button"
          className={`${className} note-column-step-toggle`}
          data-testid={`note-column-${kind}-row`}
          data-state={state}
          title={title}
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
        <div className={className} data-testid={`note-column-${kind}-row`} data-state={state}>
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
  preview,
  state,
  output,
}: {
  label: ReactNode;
  icon: ReactNode;
  preview?: string;
  state: State;
  output?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <NativeChatToolLine
      label={label}
      icon={icon}
      state={state}
      preview={preview}
      open={open}
      onOpenChange={setOpen}
      detail={output && <NativeChatToolOutput text={output} output />}
    />
  );
}
