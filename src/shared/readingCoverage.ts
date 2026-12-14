import type { NoteTurnReading } from "../core/api";

/** Whether a turn's reading summary should render a reading count line under the reply (#3977). */
export function shouldShowReadingLine(reading: NoteTurnReading | null | undefined): boolean {
  if (!reading) return false;
  if (reading.kind === "unknown") return true;
  if (reading.kind !== "open") {
    const total = reading.total ?? 0;
    if (total === 1 && reading.read === 1) return false;
    if (total === 0) return (reading.unreadable?.length ?? 0) > 0;
    return true;
  }
  return reading.read > 0 || reading.partial > 0 || reading.searched > 0;
}

/** True when a bounded set still has Documents not read in full (#3977). */
export function hasUnreadDocuments(reading: NoteTurnReading | null | undefined): boolean {
  if (!reading || reading.kind === "open" || reading.kind === "unknown" || reading.total === null) {
    return false;
  }
  return reading.total > 0 && reading.read < reading.total;
}
