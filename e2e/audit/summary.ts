/**
 * Audit summary and contract validator (#1741).
 * Inspects internal step failures, required metric keys, sample counts, blocked
 * prerequisites, contrast placeholder exclusions, and focus stops, preserving
 * partial data and blocked states rather than hiding them behind an outer green exit.
 */

export interface WalkFailure {
  test: string;
  step: string;
  error: string;
}

export interface BlockedRecord {
  reason: string;
  step?: string;
  partial?: Record<string, unknown>;
}

export type AuditCaseStatus = "complete" | "partial" | "blocked" | "failed";

export interface AuditCaseSummary {
  status: AuditCaseStatus;
  presentKeys: string[];
  missingKeys: string[];
  validationErrors: string[];
  internalFailures: WalkFailure[];
  blockedReason: string | null;
  partialData: boolean;
}

export interface ContrastSummary {
  snapshots: number;
  checked: number;
  issues: number;
  excludedPlaceholders: number;
  excludedDisabled: number;
  productContrastPass: boolean;
  note: string | null;
}

export interface FocusSummary {
  walks: number;
  stops: number;
  visibleStops: number;
  invisibleStops: number;
  invisible: Array<{ walk: string; step: number; what: string; indicator: string }>;
}

export interface AuditSummary {
  status: "complete" | "partial" | "blocked" | "failed" | "empty";
  cases: Record<string, AuditCaseSummary>;
  internalFailureCount: number;
  contrast: ContrastSummary;
  focus: FocusSummary;
}

interface CaseContract {
  requiredKeys: readonly string[];
  validate?: (results: Record<string, unknown>) => string[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const arrayLen = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

export const AUDIT_CONTRACTS: Record<string, CaseContract> = {
  A1: {
    requiredKeys: ["walk.escape.claimCard", "walk.focus.exampleMind"],
  },
  A2: {
    requiredKeys: ["walk.focus.connectYourAi", "walk.focus.settings", "walk.focus.emptyMind"],
  },
  A6: {
    requiredKeys: [
      "walk.states.ask",
      "walk.states.tab",
      "walk.states.sidebarRow",
      "walk.toast",
      "walk.toastAfter6s",
      "walk.size.screen",
      "walk.size.900x560",
      "walk.size.1280x800",
      "walk.size.1920x1200",
    ],
  },
  A7: {
    requiredKeys: ["walk.startupFrames"],
    validate: (r) =>
      arrayLen(r["walk.startupFrames"]) > 0 ? [] : ["walk.startupFrames has 0 frames"],
  },
  B0: {
    requiredKeys: ["speed.startup.electronBaseline", "speed.startup.breakdown"],
    validate: (r) => {
      const errs: string[] = [];
      if (
        "speed.startup.electronBaseline" in r &&
        arrayLen(r["speed.startup.electronBaseline"]) < 3
      ) {
        errs.push(
          `speed.startup.electronBaseline has ${arrayLen(r["speed.startup.electronBaseline"])}/3 samples`,
        );
      }
      if ("speed.startup.breakdown" in r && arrayLen(r["speed.startup.breakdown"]) < 3) {
        errs.push(
          `speed.startup.breakdown has ${arrayLen(r["speed.startup.breakdown"])}/3 samples`,
        );
      }
      return errs;
    },
  },
  B1: {
    requiredKeys: ["speed.startup.cold", "speed.startup.warm", "speed.startup.summary"],
    validate: (r) => {
      const errs: string[] = [];
      if ("speed.startup.cold" in r && arrayLen(r["speed.startup.cold"]) < 3) {
        errs.push(`speed.startup.cold has ${arrayLen(r["speed.startup.cold"])}/3 samples`);
      }
      if ("speed.startup.warm" in r && arrayLen(r["speed.startup.warm"]) < 3) {
        errs.push(`speed.startup.warm has ${arrayLen(r["speed.startup.warm"])}/3 samples`);
      }
      if ("speed.startup.summary" in r) {
        const summary = r["speed.startup.summary"];
        if (!isObj(summary) || typeof summary.warmAnswerShownMedian !== "number") {
          errs.push("speed.startup.summary missing numeric warmAnswerShownMedian");
        }
        if (!isObj(summary) || !isObj(summary.readiness)) {
          errs.push("speed.startup.summary missing readiness definition");
        }
      }
      return errs;
    },
  },
  B2: {
    requiredKeys: ["speed.typing.short", "speed.typing.long"],
  },
  B2b: {
    requiredKeys: [
      "speed.typing.proposals500",
      "speed.proposals500.reviewStepMs",
      "speed.proposals500.acceptAllMs",
      "speed.proposals500.undoMs",
    ],
    validate: (r) => {
      const errs: string[] = [];
      const typing = r["speed.typing.proposals500"];
      if (isObj(typing) && typeof typing.changeCount === "number" && typing.changeCount < 500) {
        errs.push(`speed.typing.proposals500 recorded ${typing.changeCount}/500 changes`);
      }
      return errs;
    },
  },
  B3: {
    requiredKeys: [
      "speed.scale.indexing",
      "speed.scale.dom",
      "speed.scale.library",
      "speed.startup.warm2000",
    ],
    validate: (r) => {
      const errs: string[] = [];
      const idx = r["speed.scale.indexing"];
      if (isObj(idx) && typeof idx.documents === "number" && idx.documents < 2000) {
        errs.push(`speed.scale.indexing verified ${idx.documents}/2000 documents`);
      }
      if ("speed.startup.warm2000" in r && arrayLen(r["speed.startup.warm2000"]) < 3) {
        errs.push(`speed.startup.warm2000 has ${arrayLen(r["speed.startup.warm2000"])}/3 samples`);
      }
      return errs;
    },
  },
  B4: {
    requiredKeys: ["speed.viewer", "speed.memory.afterViewer"],
    validate: (r) => {
      if (!("speed.viewer" in r)) return [];
      const errs: string[] = [];
      const viewer = r["speed.viewer"];
      if (!isObj(viewer)) return ["speed.viewer is not an object"];
      for (const format of ["pdf300", "xlsx50k", "docxImages", "markdown"]) {
        const entry = viewer[format];
        if (!isObj(entry) || arrayLen(entry.openMs) < 3) {
          errs.push(
            `speed.viewer.${format} has ${isObj(entry) ? arrayLen(entry.openMs) : 0}/3 runs`,
          );
        }
      }
      return errs;
    },
  },
  B5: {
    requiredKeys: ["speed.motion.menu", "speed.motion.typing"],
  },
  B6: {
    requiredKeys: ["speed.agent.search", "speed.agent.overhead"],
  },
};

function readFailures(results: Record<string, unknown>): WalkFailure[] {
  const raw = results["walk.failures"];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is WalkFailure =>
      isObj(entry) &&
      typeof entry.test === "string" &&
      typeof entry.step === "string" &&
      typeof entry.error === "string",
  );
}

function readBlocked(results: Record<string, unknown>): Record<string, BlockedRecord> {
  const raw = results["audit.blocked"];
  if (!isObj(raw)) return {};
  const out: Record<string, BlockedRecord> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isObj(value) && typeof value.reason === "string") {
      out[key] = {
        reason: value.reason,
        ...(typeof value.step === "string" && { step: value.step }),
        ...(isObj(value.partial) && { partial: value.partial }),
      };
    }
  }
  return out;
}

function summarizeContrast(results: Record<string, unknown>): ContrastSummary {
  const raw = results["walk.contrast"];
  let snapshots = 0;
  let checked = 0;
  let issues = 0;
  let excludedPlaceholders = 0;
  let excludedDisabled = 0;
  if (isObj(raw)) {
    for (const snap of Object.values(raw)) {
      if (!isObj(snap)) continue;
      snapshots += 1;
      if (typeof snap.checked === "number") checked += snap.checked;
      if (Array.isArray(snap.issues)) issues += snap.issues.length;
      if (isObj(snap.exclusions)) {
        if (typeof snap.exclusions.placeholders === "number") {
          excludedPlaceholders += snap.exclusions.placeholders;
        }
        if (typeof snap.exclusions.disabled === "number") {
          excludedDisabled += snap.exclusions.disabled;
        }
      }
    }
  }
  // Known placeholder exclusions must never count as an unqualified product contrast pass (#1741).
  const productContrastPass = snapshots > 0 && issues === 0 && excludedPlaceholders === 0;
  const note =
    excludedPlaceholders > 0
      ? `${excludedPlaceholders} visible placeholder(s) excluded by WCAG 1.4.3 exemption; zero collector issues does not establish placeholder contrast.`
      : null;
  return {
    snapshots,
    checked,
    issues,
    excludedPlaceholders,
    excludedDisabled,
    productContrastPass,
    note,
  };
}

function summarizeFocus(results: Record<string, unknown>): FocusSummary {
  let walks = 0;
  let stops = 0;
  let visibleStops = 0;
  const invisible: FocusSummary["invisible"] = [];
  for (const [key, value] of Object.entries(results)) {
    if (!key.startsWith("walk.focus.") || !Array.isArray(value)) continue;
    walks += 1;
    for (const entry of value) {
      if (!isObj(entry)) continue;
      stops += 1;
      if (entry.visibleFocus === true) {
        visibleStops += 1;
      } else {
        invisible.push({
          walk: key,
          step: typeof entry.step === "number" ? entry.step : 0,
          what: typeof entry.what === "string" ? entry.what : "",
          indicator: typeof entry.indicator === "string" ? entry.indicator : "none",
        });
      }
    }
  }
  return {
    walks,
    stops,
    visibleStops,
    invisibleStops: invisible.length,
    invisible,
  };
}

export function summarizeAudit(results: Record<string, unknown>): AuditSummary {
  const allFailures = readFailures(results);
  const blocked = readBlocked(results);
  const cases: Record<string, AuditCaseSummary> = {};

  const observedIds = new Set<string>();
  for (const [id, contract] of Object.entries(AUDIT_CONTRACTS)) {
    if (contract.requiredKeys.some((key) => key in results)) observedIds.add(id);
  }
  for (const failure of allFailures) observedIds.add(failure.test);
  for (const id of Object.keys(blocked)) observedIds.add(id);

  for (const id of [...observedIds].sort()) {
    const contract = AUDIT_CONTRACTS[id];
    const required = contract?.requiredKeys ?? [];
    const presentKeys = required.filter((key) => key in results);
    const missingKeys = required.filter((key) => !(key in results));
    const validationErrors = contract?.validate ? contract.validate(results) : [];
    const internalFailures = allFailures.filter((f) => f.test === id);
    const blockedEntry = blocked[id] ?? null;
    const hasData = presentKeys.length > 0 || blockedEntry?.partial !== undefined;

    let status: AuditCaseStatus;
    if (blockedEntry !== null) {
      status = "blocked";
    } else if (
      missingKeys.length === 0 &&
      validationErrors.length === 0 &&
      internalFailures.length === 0
    ) {
      status = "complete";
    } else if (hasData) {
      status = "partial";
    } else {
      status = "failed";
    }

    cases[id] = {
      status,
      presentKeys,
      missingKeys,
      validationErrors,
      internalFailures,
      blockedReason: blockedEntry?.reason ?? null,
      partialData: status !== "complete" && hasData,
    };
  }

  const statuses = Object.values(cases).map((each) => each.status);
  let status: AuditSummary["status"];
  if (statuses.length === 0 && allFailures.length === 0) {
    status = "empty";
  } else if (statuses.includes("failed") || allFailures.length > 0) {
    status = "failed";
  } else if (statuses.includes("blocked")) {
    status = "blocked";
  } else if (statuses.includes("partial")) {
    status = "partial";
  } else {
    status = "complete";
  }

  return {
    status,
    cases,
    internalFailureCount: allFailures.length,
    contrast: summarizeContrast(results),
    focus: summarizeFocus(results),
  };
}
