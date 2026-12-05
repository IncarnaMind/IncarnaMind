// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput, AiOutputKind, AiOutputVersion } from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { formatDateTime, formatFullDateTime } from "../../../../shared/dates";
import type { MessageKey, MessageParams } from "../../../../shared/i18n";
import { shortModel } from "../../../../shared/modelName";
import { KIND_LABELS } from "../../fileInfo";

export type TranslateFn = (key: MessageKey, params?: MessageParams) => string;

export const ARTIFACT_KIND_KEYS: Record<AiOutputKind, MessageKey> = {
  note: "artifacts.kind.note",
  canvas: "artifacts.kind.canvas",
  word: "artifacts.kind.word",
  file: "artifacts.kind.file",
};

export function artifactName(item: Pick<AiOutput, "kind" | "name">, t: TranslateFn): string {
  const trimmed = item.name.trim();
  if (trimmed !== "") return trimmed;
  if (item.kind === "note") return t("mind.untitled");
  if (item.kind === "canvas") return t("canvas.untitled");
  return t("artifacts.untitled");
}

export function artifactVersionName(
  item: AiOutput,
  version: AiOutputVersion | null,
  t: TranslateFn,
): string {
  const name =
    version !== null
      ? item.kind === "note"
        ? version.name
        : version.name.trim()
          ? version.name
          : item.name
      : item.name;
  return artifactName({ kind: item.kind, name }, t);
}

export function artifactFilterKindLabel(kind: AiOutputKind, t: TranslateFn): string {
  return t(ARTIFACT_KIND_KEYS[kind]);
}

export function artifactKindLabel(item: AiOutput, t: TranslateFn): string {
  if (item.kind === "file" && item.file) {
    return t("artifacts.kind.fileFormat", { format: t(KIND_LABELS[item.file.fileKind]) });
  }
  return t(ARTIFACT_KIND_KEYS[item.kind]);
}

export function artifactFileFormatLabel(item: AiOutput, t: TranslateFn): string {
  if (item.kind === "word") return t("artifacts.kind.word");
  if (item.file) return t(KIND_LABELS[item.file.fileKind]);
  return t("artifacts.kind.file");
}

export function artifactProgramLabel(item: Pick<AiOutput, "program">, t: TranslateFn): string {
  const trimmed = item.program.trim();
  return trimmed !== "" ? trimmed : t("artifacts.program.unknown");
}

export function artifactModelLabel(item: Pick<AiOutput, "model">): string | null {
  const raw = item.model?.trim();
  return raw ? shortModel(raw) : null;
}

export function artifactMadeByLabel(
  item: Pick<AiOutput, "program" | "model">,
  t: TranslateFn,
): string {
  const program = artifactProgramLabel(item, t);
  const model = artifactModelLabel(item);
  return model ? `${program} · ${model}` : program;
}

export function formatArtifactWhen(iso: string, language: Language, now?: Date): string {
  return formatDateTime(iso, language, now ? { now } : undefined);
}

export function formatArtifactFullWhen(iso: string, language: Language): string {
  return formatFullDateTime(iso, language);
}
