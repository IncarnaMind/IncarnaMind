import type { CheckRulesTracker, PageRules, RulesWay } from "./checkRulesPaging";
import type { CheckHolds, JudgingRules } from "./ownCheck";

/**
 * Builds the plain `howOf` and optional Passage-attached `givenHow` callbacks for a shared draw
 * so preloaded offers and their handed-on conversation pages share the same rules wiring (#4036).
 */
export function checkRulesCallbacks(
  rulesTracker: CheckRulesTracker,
  params: {
    readonly mindId: string;
    readonly folderId: string | null;
    readonly offerFolderId?: string | null;
    readonly notRead: boolean;
    readonly way: RulesWay;
    readonly isConversation: boolean;
    readonly withPassages: boolean;
    readonly onSent: (sent: JudgingRules | undefined) => void;
  },
): {
  howOf: (holds: CheckHolds) => PageRules;
  givenHow?: (holds: CheckHolds) => { how: string; commit: () => void };
} {
  const build = (given: boolean, holds: CheckHolds, folderId: string | null) =>
    rulesTracker.howFor(
      params.mindId,
      { given, folderId, ...holds, notRead: params.notRead },
      params.way,
    );
  return {
    howOf: (holds) => {
      const rules = build(!params.isConversation, holds, params.folderId);
      params.onSent(rules.sent);
      return rules;
    },
    ...(params.withPassages && {
      givenHow: (holds) => {
        const rules = build(true, holds, params.offerFolderId ?? params.folderId);
        return {
          how: rules.how,
          commit: () => params.onSent(rules.sent),
        };
      },
    }),
  };
}
