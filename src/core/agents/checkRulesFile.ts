import type { MessageKey, MessageParams } from "../../shared/i18n/types";
import type { CheckRulesTracker, RulesWay } from "./checkRulesPaging";
import { CONVERSATION_CHECK_RULES_FILE } from "./conversationFilesFormat";
import { foldFileKey, normalizeLookupPath } from "./conversationFilesPaths";
import { type JudgingRules, RULES_GIVEN } from "./ownCheck";
import { type ResultBound, resultFits } from "./resultBound";

/** How long a pending rules-file task entry stays live before expiring (matches `RULES_TASK_TTL_MS`). */
const RULES_FILE_TASK_TTL_MS = 30 * 60 * 1_000;

/**
 * Pure JS 128-bit content digest for `check-rules.txt` versioning (portable, no Node built-ins; #4875).
 */
export function rulesVersionOf(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (c * 31 + i), 0xc2b2ae35);
    h4 = Math.imul(h4 ^ ((c << 7) ^ (i >>> 1)), 0x27d4eb2d);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `${text.length.toString(16)}-${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}`;
}

/** True when `rawPath` points to the conversation root's `check-rules.txt` file (#4875). */
export function isCheckRulesPath(
  rawPath: string,
  roots: readonly string[] | undefined,
  allowRelative: boolean,
): boolean {
  const normalized = normalizeLookupPath(rawPath, { roots, allowRelative });
  return (
    normalized !== null && foldFileKey(normalized) === foldFileKey(CONVERSATION_CHECK_RULES_FILE)
  );
}

/** True when previously delivered/read `covered` rules already cover `need` (#4875). */
export function judgingRulesCover(
  covered: JudgingRules | undefined,
  need: JudgingRules,
  allowGivenDowngrade = false,
): boolean {
  if (!covered) return false;
  const same =
    covered.folderId === need.folderId &&
    Boolean(covered.conversationFiles) === Boolean(need.conversationFiles) &&
    covered.libraryDir === need.libraryDir &&
    (covered.given === need.given || (allowGivenDowngrade && !need.given && covered.given));
  return (
    same &&
    (!need.framed || covered.framed) &&
    (!need.sheets || covered.sheets) &&
    (!need.notRead || covered.notRead) &&
    (!need.rows || covered.rows)
  );
}

/**
 * Per-conversation in-memory check-rules file state (#4875): tracks which rules version was
 * written to `check-rules.txt`, whether a completed `read` step read that exact version, and
 * which `JudgingRules` this live conversation session has already read or received.
 */
export interface ConversationCheckRulesState {
  covers(need: JudgingRules, narrowSuffix: string): JudgingRules | null;
  recordWritten(version: string, rules: JudgingRules, narrowSuffix: string): void;
  recordRead(): void;
  hasRead(version: string): boolean;
  markDelivered(rules: JudgingRules, narrowSuffix: string): void;
  reset(): void;
}

export function createConversationCheckRulesState(): ConversationCheckRulesState {
  let written: { version: string; rules: JudgingRules; narrowSuffix: string } | null = null;
  const readVersions = new Set<string>();
  let covered: { rules: JudgingRules; narrowSuffix: string } | null = null;

  const mergeCovered = (rules: JudgingRules, narrowSuffix: string): void => {
    if (
      covered &&
      covered.narrowSuffix === narrowSuffix &&
      covered.rules.folderId === rules.folderId &&
      Boolean(covered.rules.conversationFiles) === Boolean(rules.conversationFiles) &&
      covered.rules.libraryDir === rules.libraryDir &&
      covered.rules.given === rules.given
    ) {
      covered = {
        narrowSuffix,
        rules: {
          ...rules,
          framed: rules.framed || covered.rules.framed,
          sheets: rules.sheets || covered.rules.sheets,
          notRead: rules.notRead || covered.rules.notRead,
          rows: rules.rows || covered.rules.rows,
        },
      };
      return;
    }
    covered = { rules, narrowSuffix };
  };

  return {
    covers(need, narrowSuffix) {
      if (!covered || covered.narrowSuffix !== narrowSuffix) return null;
      return judgingRulesCover(covered.rules, need) ? covered.rules : null;
    },
    recordWritten(version, rules, narrowSuffix) {
      written = { version, rules, narrowSuffix };
    },
    recordRead() {
      if (!written) return;
      readVersions.add(written.version);
      mergeCovered(written.rules, written.narrowSuffix);
    },
    hasRead(version) {
      return readVersions.has(version);
    },
    markDelivered(rules, narrowSuffix) {
      mergeCovered(rules, narrowSuffix);
    },
    reset() {
      written = null;
      readVersions.clear();
      covered = null;
    },
  };
}

/** Pending sentence task handed out with a rules-file pointer, awaiting a completed file read (#4875). */
export interface PendingRulesFileTask {
  readonly mindId: string;
  readonly version: string;
  readonly fullRules: string;
  readonly sent: JudgingRules;
  readonly narrowSuffix: string;
  readonly again: boolean;
  readonly onlyQueries?: readonly string[];
}

export function createPendingRulesFiles() {
  const entries = new Map<string, PendingRulesFileTask & { readonly at: number }>();

  const prune = (now = Date.now()) => {
    const cutoff = now - RULES_FILE_TASK_TTL_MS;
    for (const [task, entry] of entries) {
      if (entry.at <= cutoff) entries.delete(task);
    }
  };

  return {
    remember(task: string, entry: PendingRulesFileTask): void {
      prune();
      entries.set(task, { ...entry, at: Date.now() });
    },
    forgetMind(mindId: string): void {
      for (const [task, entry] of entries) {
        if (entry.mindId === mindId) entries.delete(task);
      }
    },
    /**
     * Resolves a reported task: `"none"` when not waiting on a rules file, `"read"` when the
     * rules file was read (consuming the entry), or `"unread"` when reported without reading it.
     */
    resolve(
      task: string,
      state: ConversationCheckRulesState | undefined,
    ):
      | { readonly kind: "none" }
      | { readonly kind: "read"; readonly entry: PendingRulesFileTask }
      | { readonly kind: "unread"; readonly entry: PendingRulesFileTask } {
      prune();
      const entry = entries.get(task);
      if (!entry) return { kind: "none" };
      entries.delete(task);
      if (state?.hasRead(entry.version)) {
        return { kind: "read", entry };
      }
      return { kind: "unread", entry };
    },
  };
}

export interface RulesFileChoice {
  readonly version: string;
  readonly fullRules: string;
  readonly sent: JudgingRules;
  readonly narrowSuffix: string;
}

/**
 * Resolves `check-rules.txt` delivery when inline rules exceed `bound`: reuses a live read
 * session via `RULES_GIVEN`, writes/refreshes `check-rules.txt` otherwise, or falls back to
 * inline rules when unavailable (#4875).
 */
export async function resolveRulesFileHow(params: {
  readonly resolved: {
    readonly how: string;
    readonly sent?: JudgingRules;
    readonly need?: JudgingRules;
  };
  readonly useFile: boolean;
  readonly bound: ResultBound;
  readonly narrowSuffix: string;
  readonly checkRules?: ConversationCheckRulesState;
  readonly writeCheckRules?: (text: string, version: string) => Promise<string | null>;
  readonly markGiven: (sent: JudgingRules) => void;
  readonly t: (key: MessageKey, params?: MessageParams) => string;
}): Promise<{ how: string; sent?: JudgingRules; rulesFile?: RulesFileChoice }> {
  const { resolved, useFile, bound, narrowSuffix, checkRules, writeCheckRules, markGiven, t } =
    params;
  if (!useFile || resolved.sent === undefined || resultFits({ how: resolved.how }, bound)) {
    return resolved.sent !== undefined
      ? { how: resolved.how, sent: resolved.sent }
      : { how: resolved.how };
  }
  const alreadyCovered = resolved.need ? checkRules?.covers(resolved.need, narrowSuffix) : null;
  if (alreadyCovered) {
    markGiven(alreadyCovered);
    return { how: RULES_GIVEN };
  }
  if (!writeCheckRules) return { how: resolved.how, sent: resolved.sent };
  const version = rulesVersionOf(resolved.how);
  const file = await writeCheckRules(resolved.how, version);
  if (!file) return { how: resolved.how, sent: resolved.sent };
  checkRules?.recordWritten(version, resolved.sent, narrowSuffix);
  return {
    how: t("agents.check.rulesFile", { file }),
    rulesFile: { version, fullRules: resolved.how, sent: resolved.sent, narrowSuffix },
  };
}

type CheckHolds = { framed: boolean; sheets: boolean; rows: boolean };

/**
 * Builds the plain `howOf` and optional Passage-attached `givenHow` callbacks for a shared draw
 * so preloaded offers and their handed-on conversation pages share the same rules wiring (#4036, #4875).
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
    readonly useRulesFile?: boolean;
    readonly onSent: (sent: JudgingRules | undefined) => void;
    readonly onRulesFile?: (rulesFile: RulesFileChoice | undefined) => void;
  },
): {
  howOf: (holds: CheckHolds) => string | Promise<string>;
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
      if (params.useRulesFile) {
        return rulesTracker
          .howForFile(
            params.mindId,
            {
              given: !params.isConversation,
              folderId: params.folderId,
              ...holds,
              notRead: params.notRead,
            },
            params.way,
            true,
          )
          .then((rules) => {
            params.onSent(rules.sent);
            params.onRulesFile?.(rules.rulesFile);
            return rules.how;
          });
      }
      const rules = build(!params.isConversation, holds, params.folderId);
      params.onSent(rules.sent);
      params.onRulesFile?.(undefined);
      return rules.how;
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
