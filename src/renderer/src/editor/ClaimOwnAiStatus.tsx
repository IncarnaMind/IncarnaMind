import { type RefObject, useEffect, useRef, useState } from "react";
import type { ClaimCheckFailure } from "../../../core/api";
import { runnerName, useAskedAgent } from "../askedAgent";
import { askAgent } from "../askYourAi";
import { ownCheckProblemKey } from "../components/agents/agentWords";
import { buttonStyle } from "../components/ui";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { type ClaudeCodeFix, claudeCodeNeed, useClaudeCodeFix } from "../useClaudeCodeFix";
import { measureCardRoom, scrollsWhole } from "./claimCardRoom";
import { setOwnAiClaimProblem, useOwnAiClaimProblems } from "./followClaimCheck";

/**
 * Keeps a multi-part card's height steady while its rows settle (#2313), lets a whole-sentence
 * check grow to its full result (#4265), and tracks whether the quote scroll area overflows, or
 * the card scrolls whole (`data-whole`) for want of room for a quote (#4956).
 */
/** State that resets cleanly whenever `key` changes without unmounting its parent popover. */
export function useKeyedState<T>(
  key: string,
  initial: () => T,
): [T, (next: T | ((was: T) => T)) => void] {
  const [entry, setEntry] = useState<{ key: string; value: T }>(() => ({
    key,
    value: initial(),
  }));
  const value = entry.key === key ? entry.value : initial();
  const setValue = (next: T | ((was: T) => T)) =>
    setEntry((prev) => {
      const current = prev.key === key ? prev.value : initial();
      return { key, value: typeof next === "function" ? (next as (was: T) => T)(current) : next };
    });
  return [value, setValue];
}

export function useClaimCardBox(
  rootRef: RefObject<HTMLDivElement | null>,
  state: string,
  partsShown: boolean,
  mindId: string | null | undefined,
  checkId?: string,
) {
  const [held, setHeld] = useState<{ id: string | undefined; height: number } | null>(null);
  const heldHeight = held && held.id === checkId ? held.height : null;
  const holdHeight = state === "checking" && partsShown && Boolean(mindId);
  useEffect(() => {
    if (!partsShown) {
      setHeld(null);
      return;
    }
    if (!holdHeight || heldHeight !== null) return;
    const height = rootRef.current?.offsetHeight ?? 0;
    if (height > 0) setHeld({ id: checkId, height });
  }, [holdHeight, heldHeight, partsShown, rootRef, checkId]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const area = scrollRef.current;
    if (!area || typeof ResizeObserver !== "function") return;
    const card = rootRef.current;
    const measure = () => {
      const room = card && measureCardRoom(card, area);
      card?.toggleAttribute("data-whole", room !== null && scrollsWhole(room));
      setScrolls(area.scrollHeight > area.clientHeight + 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    for (const each of card ? [card, ...card.children] : []) observer.observe(each);
    const observed = new Set<Element>();
    const syncChildren = () => {
      const current = new Set(area.children);
      for (const prev of observed) {
        if (!current.has(prev)) {
          observer.unobserve(prev);
          observed.delete(prev);
        }
      }
      for (const child of current) {
        if (!observed.has(child)) {
          observer.observe(child);
          observed.add(child);
        }
      }
    };
    syncChildren();
    const children = new MutationObserver(() => {
      syncChildren();
      measure();
    });
    children.observe(area, { childList: true });
    return () => {
      observer.disconnect();
      children.disconnect();
    };
  }, [rootRef]);

  return { heldHeight, scrollRef, scrolls };
}

const BY_LINK_PROBLEMS = new Set([
  "outside",
  "unreadable",
  "check-unsupported",
  "managed-settings",
  "isolation",
]);

const SETTINGS_PROBLEMS = new Set(["missing", "unavailable", "beyond-reach"]);

export function useOwnCheckRunningLine(
  mindId: string | null | undefined,
  noModel: boolean,
): string | null {
  const asked = useAskedAgent(mindId ? { kind: "check", mindId } : null);
  return noModel && asked?.asked.background === true && asked.asked.state === "working"
    ? asked.words
    : null;
}

export function ClaimOwnAiStatus({
  mindId,
  runningLine,
  markReason,
  markAgent,
  onRetry,
  onClose,
}: {
  mindId: string | null | undefined;
  runningLine: string | null;
  markReason: ClaimCheckFailure | null;
  markAgent: string | null;
  onRetry(): void;
  onClose(): void;
}) {
  const t = useT();
  const problem = useOwnAiClaimProblems((state) => (mindId ? state.byMind[mindId] : undefined));
  const openSettings = useAppStore((state) => state.openSettings);
  const fix = useClaudeCodeFix(
    mindId && problem
      ? claudeCodeNeed(problem.problem, problem.pairing.client)
      : claudeCodeNeed(markReason, markAgent && markAgent !== "Claude Code" ? null : "claude-code"),
    "claim",
  );

  useEffect(() => {
    if (!mindId) return;
    return () => setOwnAiClaimProblem(mindId, null);
  }, [mindId]);

  if (runningLine) {
    return (
      <p role="status" data-testid="claim-note-running" className="citation-card-note">
        {runningLine}
      </p>
    );
  }
  if (mindId && problem) {
    const agent = runnerName({ agent: problem.pairing, background: true });
    const key = ownCheckProblemKey(problem.problem, problem.pairing.client, { background: true });
    const text = t(key, {
      agent,
      found: problem.versions?.found ?? "",
      lowest: problem.versions?.lowest ?? "",
    });
    const openSettingsAction = SETTINGS_PROBLEMS.has(problem.problem);
    const byLinkOnly = BY_LINK_PROBLEMS.has(problem.problem);
    const byLink = byLinkOnly || problem.problem === "too-old";
    const showRetry = !openSettingsAction && !byLinkOnly && fix?.instead === undefined;
    return (
      <div data-testid="claim-own-ai-problem" role="status" className="claim-card-problem">
        <p>{fix?.words ?? text}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <FixButtons fix={fix} />
          {openSettingsAction && (
            <button
              type="button"
              data-testid="claim-open-settings"
              className={buttonStyle("primary", "sm")}
              onClick={() => {
                setOwnAiClaimProblem(mindId, null);
                onClose();
                openSettings("ai");
              }}
            >
              {t("agents.ownCheck.openSettings")}
            </button>
          )}
          {byLink && (
            <button
              type="button"
              data-testid="claim-ask-agent"
              className={buttonStyle(fix?.action ? "secondary" : "primary", "sm")}
              onClick={() => {
                setOwnAiClaimProblem(mindId, null);
                onClose();
                void askAgent(problem.pairing, mindId, { kind: "check" });
              }}
            >
              {t("agents.ask.action", { agent })}
            </button>
          )}
          {showRetry && (
            <button
              type="button"
              data-testid="claim-own-ai-retry"
              className={buttonStyle(fix?.action || byLink ? "secondary" : "primary", "sm")}
              onClick={() => {
                setOwnAiClaimProblem(mindId, null);
                onRetry();
              }}
            >
              {t("claim.checkAgain")}
            </button>
          )}
        </div>
      </div>
    );
  }
  if (markReason === "beyond-reach") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="claim-open-settings"
          className={buttonStyle("primary", "sm")}
          onClick={() => {
            onClose();
            openSettings("ai");
          }}
        >
          {t("agents.ownCheck.openSettings")}
        </button>
      </div>
    );
  }
  if (fix) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2">
        {fix.words && <p>{fix.words}</p>}
        <FixButtons fix={fix} />
      </div>
    );
  }
  return null;
}

function FixButtons({ fix }: { fix: ClaudeCodeFix | null }) {
  return [fix?.action, fix?.instead].map(
    (action, at) =>
      action && (
        <button
          key={action.testId}
          type="button"
          data-testid={action.testId}
          className={buttonStyle(at === 0 ? "primary" : "secondary", "sm")}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ),
  );
}
