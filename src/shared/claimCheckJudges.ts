import type { ClaimCheckAttributes, ClaimCheckBasis } from "../core/api";

export type JudgeIdentity = Partial<Pick<ClaimCheckBasis, "providerId" | "modelId" | "agent">>;

/** True when `record`'s optional providerId/modelId/agent fields are valid (absent, null, or string). */
export const hasValidJudgeIdentity = (record: Record<string, unknown>): boolean =>
  !["providerId", "modelId", "agent"].some(
    (key) => record[key] !== undefined && record[key] !== null && typeof record[key] !== "string",
  );

/** Reads optional providerId/modelId/agent fields from a stored part/judgment record. */
export const readJudgeIdentity = (record: Record<string, unknown>): JudgeIdentity => ({
  ...((record.providerId === null || typeof record.providerId === "string") && {
    providerId: record.providerId,
  }),
  ...((record.modelId === null || typeof record.modelId === "string") && {
    modelId: record.modelId,
  }),
  ...((record.agent === null || typeof record.agent === "string") && { agent: record.agent }),
});

/** Inherits providerId/modelId/agent from `fallback` only when `own` defines no judge identity. */
export const inheritJudgeIdentity = (
  own: JudgeIdentity,
  fallback: JudgeIdentity,
): JudgeIdentity => {
  if (own.providerId !== undefined || own.modelId !== undefined || own.agent !== undefined) {
    return {
      providerId: own.providerId ?? null,
      modelId: own.modelId ?? null,
      ...(own.agent !== undefined && { agent: own.agent }),
    };
  }
  return {
    providerId: fallback.providerId,
    modelId: fallback.modelId,
    ...(fallback.agent !== undefined && { agent: fallback.agent }),
  };
};

/** A model that judged what a sentence's verdict shows, and when. */
export interface CheckJudge {
  providerId: string | null;
  modelId: string | null;
  agent?: string | null;
  checkedAt: string;
}

const isVerdict = (state: unknown): boolean =>
  state === "supported" || state === "unsupported" || state === "contradicted";

/**
 * Who judged what a sentence's verdict shows (#1667), oldest first: each part's own model and time,
 * a figure's and the rest of its sentence's where they were judged apart, else the check's. A
 * judgment with no model or time named is left out; none for a sentence with no verdict.
 */
export function checkJudges(check: ClaimCheckAttributes): CheckJudge[] {
  if (!isVerdict(check.state)) return [];
  type Judged = {
    providerId?: string | null;
    modelId?: string | null;
    agent?: string | null;
    checkedAt?: string;
    kept?: true;
  };
  // A judgment without a model or time of its own has its owner's: a part's figure its part's.
  const judge = (...owners: Judged[]): CheckJudge[] => {
    const chain = [...owners, check];
    const by = chain.find((each) => each.modelId !== undefined || each.agent !== undefined);
    const checkedAt = chain.find((each) => each.checkedAt)?.checkedAt;
    const hasIdentity = Boolean(by?.modelId || by?.agent);
    return by && hasIdentity && checkedAt
      ? [
          {
            providerId: by.providerId ?? null,
            modelId: by.modelId ?? null,
            ...(by.agent ? { agent: by.agent } : {}),
            checkedAt,
          },
        ]
      : [];
  };
  const shown = (each: { verdict?: unknown; state?: unknown; kept?: true }) =>
    isVerdict(each.verdict ?? each.state) && !each.kept;
  const judges = check.parts?.length
    ? check.parts.filter(shown).flatMap((part) => {
        const within = [
          ...(part.figures ?? []).map((figure) => figure.result),
          ...(part.remainder ? [part.remainder] : []),
        ].filter(shown);
        return within.length > 0 ? within.flatMap((result) => judge(result, part)) : judge(part);
      })
    : check.figures?.length
      ? [...check.figures, ...(check.remainder ? [check.remainder] : [])]
          .filter(shown)
          .flatMap((child) => judge(child))
      : judge(check);
  return judges.sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
}

/**
 * The models a verdict card's last line names, each once in the order used, and the latest time
 * (#1667); null when no judgment names one.
 */
export function checkedWith(check: ClaimCheckAttributes): {
  models: { providerId: string | null; modelId: string | null; agent?: string | null }[];
  checkedAt: string;
} | null {
  const judges = checkJudges(check);
  const latest = judges.at(-1);
  if (!latest) return null;
  const models = new Map(
    judges.map(({ providerId, modelId, agent }) => [
      `${providerId}\u0000${agent ?? ""}\u0000${modelId ?? ""}`,
      { providerId, modelId, ...(agent ? { agent } : {}) },
    ]),
  );
  return { models: [...models.values()], checkedAt: latest.checkedAt };
}
