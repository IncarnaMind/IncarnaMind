import { useMemo } from "react";
import { type Transcript, transcriptUnits } from "../../../core/documents/formats/vtt";
import type { TranscriptLine } from "../../../shared/speakers";
import type { PartRow } from "./transcriptTurnRows";

export function useTranscriptUnits(transcript: Transcript) {
  return useMemo(() => transcriptUnits(transcript), [transcript]);
}

export function useTranscriptLines(parts: readonly PartRow[]) {
  return useMemo<TranscriptLine[]>(
    () =>
      parts.flatMap(({ cue, part }) =>
        cue.speaker === null ? [] : [{ startMs: part.startMs, label: part.label }],
      ),
    [parts],
  );
}
