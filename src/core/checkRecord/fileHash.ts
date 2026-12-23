import { escapeHtml } from "../exports/escapeHtml";
import type { Translator } from "./labels";
import type { RecordDocument } from "./read";

/** The SHA-256 of the file a result rests on, and of the one that reads the same now: whole, or shortened. */
export function fileHashes(
  evidence: RecordDocument | null,
  whole: boolean,
  t: Translator,
): string[] {
  if (!evidence?.sha256) return [];
  const code = (sha256: string) =>
    `<code class="record-hash">${escapeHtml(whole ? sha256 : `${sha256.slice(0, 4)}…${sha256.slice(-4)}`)}</code>`;
  return [
    `SHA-256 ${code(evidence.sha256)}`,
    ...(evidence.sha256Now
      ? [`${escapeHtml(t("checkRecord.readsTheSame"))} ${code(evidence.sha256Now)}`]
      : []),
  ];
}
