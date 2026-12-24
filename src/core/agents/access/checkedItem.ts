import type { EvidenceExclusion } from "../../api";
import { ASKED_CHECK_MS, type CallHears, type RunGrant } from "../askedChecks";
import type { RulesDeliveryOutcome } from "../checkRulesPaging";
import type { AgentAccessDeps } from "./deps";

export type LeftOut = ReadonlyMap<string, EvidenceExclusion>;

const NOTHING: LeftOut = new Map();

/**
 * What the check this connection is making leaves out of its own evidence: the item checked, in
 * every version and copy, and its earlier drafts, unless the User counts them (#5070). A run
 * IncarnaMind started for a check makes that one; any other connection makes the check it last
 * took sentences of, until it ends, its turn is over or nothing was heard of it for
 * `ASKED_CHECK_MS`, so a check left halfway never keeps a User's file from a later question.
 */
export function createCheckedItem(
  deps: Pick<AgentAccessDeps, "leftOutOfCheck" | "now">,
  grant: RunGrant | undefined,
) {
  let going: { targetId: string; at: number; over: () => boolean } | null = null;
  const targetNow = (): string | null => {
    if (grant?.kind === "check") return grant.mindId;
    if (going && (going.over() || Date.parse(deps.now()) - going.at > ASKED_CHECK_MS)) going = null;
    return going?.targetId ?? null;
  };
  const ended = (targetId: string): void => {
    if (going?.targetId === targetId) going = null;
  };
  return {
    leftOut(): LeftOut {
      const targetId = targetNow();
      return (targetId !== null && deps.leftOutOfCheck?.(targetId)) || NOTHING;
    },
    /** A call that gave a check's sentences or took its results: the check goes on, or ended. */
    heard(rules: RulesDeliveryOutcome<unknown> | undefined, hears: CallHears | null): void {
      if (!rules) return;
      if (rules.ended) ended(rules.mindId);
      else {
        going = {
          targetId: rules.mindId,
          at: Date.parse(deps.now()),
          over: () => hears?.stopped() ?? false,
        };
      }
    },
    ended,
  };
}
