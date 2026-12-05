// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { useState } from "react";
import type { NoteStep } from "../../../../core/api";
import { useT } from "../../i18n";
import { SparkLineIcon } from "../icons";
import { NativeChatToolLine, NativeChatToolOutput } from "./NativeChatToolRun";

export function NativeChatReasoningRow({
  step,
}: {
  step: Extract<NoteStep, { kind: "reasoning" }>;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = step.going
    ? t("noteAsk.pill.thinking")
    : step.startedAt !== undefined && step.completedAt !== undefined
      ? t("noteColumn.reasoning.duration", {
          count: Math.max(1, Math.round((step.completedAt - step.startedAt) / 1000)),
        })
      : t("noteColumn.reasoning.thought");
  const peek = step.going ? step.text.trim().replace(/\s+/g, " ").slice(-160) : "";
  return (
    <NativeChatToolLine
      kind="reasoning"
      state={step.going ? "running" : "done"}
      label={label}
      icon={
        <span className="note-column-step-icon">
          <SparkLineIcon aria-hidden="true" />
        </span>
      }
      preview={peek}
      open={open}
      onOpenChange={setOpen}
      detail={step.text.trim() !== "" && <NativeChatToolOutput text={step.text} />}
    />
  );
}
