// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput, AiOutputVersion } from "../../../../core/api";
import { useT } from "../../i18n";
import { OpenLineIcon } from "../icons";
import { buttonStyle } from "../ui";
import { canOpenArtifact, openArtifact } from "./artifact-open";

export function ArtifactActions({
  item,
  version,
  onOpened,
}: {
  item: AiOutput;
  version?: AiOutputVersion | null;
  onOpened?: () => void;
}) {
  const t = useT();
  const openable = canOpenArtifact(item);
  const label =
    item.kind === "word" || item.kind === "file"
      ? t("artifacts.openInLibrary")
      : t("artifacts.open");

  return (
    <div className="flex shrink-0 items-center gap-2">
      <button
        type="button"
        data-testid="artifact-drawer-open"
        disabled={!openable}
        title={
          item.deleted
            ? t(item.kind === "note" ? "artifacts.deleted.note" : "artifacts.deleted.file")
            : label
        }
        onClick={() => {
          if (!openable) return;
          openArtifact(item, version);
          onOpened?.();
        }}
        className={buttonStyle("primary", "sm")}
      >
        <OpenLineIcon />
        <span>{label}</span>
      </button>
    </div>
  );
}
