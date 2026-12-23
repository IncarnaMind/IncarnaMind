import type { ClaimCheckBasis, ClaimCheckResult } from "./api";

export type CheckVerdictKind =
  | "supported"
  | "contradicted"
  | "unsupported"
  | "not_found"
  | "not_checked"
  | "nothing_to_check";

export interface CheckVerdictEntry {
  id: string;
  verdict: CheckVerdictKind;
}

export interface CheckVerdictSummary {
  totalSentences: number;
  supported: number;
  contradicted: number;
  unsupported: number;
  not_found: number;
  not_checked: number;
}

export interface CheckReportUsage {
  mindId: string;
  verdicts: readonly CheckVerdictEntry[];
  finished: boolean;
  /** True when the check ended part-way for a final reason such as a newer-version Note (#4392). */
  stopped?: boolean;
  /** Why a check stopped part-way when it was not the User's Stop (#4392). */
  stopReason?: "newer-version";
  /** The disk is full: nothing more the check finds can be kept. */
  diskFull?: true;
  unkept: number;
}

function verdictKindFrom(
  state: string,
  unsupportedWord?: string | null,
): Exclude<CheckVerdictKind, "nothing_to_check"> {
  if (state === "supported") return "supported";
  if (state === "contradicted") return "contradicted";
  if (state === "unsupported") {
    return unsupportedWord === "not-found" ? "not_found" : "unsupported";
  }
  return "not_checked";
}

export function verdictKindOf(
  result: ClaimCheckResult,
): Exclude<CheckVerdictKind, "nothing_to_check"> {
  return verdictKindFrom(
    result.verdict,
    result.verdict === "unsupported" ? result.unsupported?.word : null,
  );
}

export function verdictSummaryOfMarks(
  marks: readonly { check: Pick<ClaimCheckBasis, "id" | "state" | "unsupported"> }[],
): CheckVerdictSummary {
  const tracker = createCheckVerdictTracker();
  for (const { check } of marks) {
    tracker.record([
      { id: check.id, verdict: verdictKindFrom(check.state, check.unsupported?.word) },
    ]);
  }
  return tracker.summary();
}

export function createCheckVerdictTracker() {
  const bySentence = new Map<string, CheckVerdictKind>();
  let extraUnkept = 0;

  return {
    record(entries: readonly CheckVerdictEntry[]): void {
      for (const entry of entries) bySentence.set(entry.id, entry.verdict);
    },
    addUnkept(count: number): void {
      if (count > 0) extraUnkept += count;
    },
    summary(): CheckVerdictSummary {
      let supported = 0;
      let contradicted = 0;
      let unsupported = 0;
      let not_found = 0;
      let not_checked = extraUnkept;
      for (const verdict of bySentence.values()) {
        if (verdict === "supported") supported += 1;
        else if (verdict === "contradicted") contradicted += 1;
        else if (verdict === "unsupported") unsupported += 1;
        else if (verdict === "not_found") not_found += 1;
        else if (verdict === "not_checked") not_checked += 1;
      }
      return {
        totalSentences: bySentence.size + extraUnkept,
        supported,
        contradicted,
        unsupported,
        not_found,
        not_checked,
      };
    },
  };
}

export type CheckVerdictTracker = ReturnType<typeof createCheckVerdictTracker>;
