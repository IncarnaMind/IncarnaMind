import type { NoteAction, NoteActionOurTool } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import type { useT } from "../../i18n";
import { visible, visibleExactly } from "../../visibleText";
import { AGENT_DID, AGENT_DID_ANY, AGENT_DOING, AGENT_STARTED } from "./agentToolWords";

type Translate = ReturnType<typeof useT>;

const QUOTES = /[“”]/g;
const codeOf = (mark: string) => `⟨U+${mark.charCodeAt(0).toString(16).toUpperCase()}⟩`;
const cleanTarget = (target: string | undefined): string =>
  target ? visible(target).replace(QUOTES, codeOf).trim() : "";

const isFrontThisNote = (ourTool: NoteActionOurTool, frontMindId?: string): boolean =>
  ourTool.thisNote === true &&
  ourTool.mindId !== undefined &&
  frontMindId !== undefined &&
  ourTool.mindId === frontMindId;

/** Base verb phrase for one of IncarnaMind's own Tools, shared by ask headings and not-run steps (#4850). */
export function ourToolPhrase(
  t: Translate,
  ourTool: NoteActionOurTool,
  frontMindId?: string,
): string {
  const { tool } = ourTool;
  const thisNote = isFrontThisNote(ourTool, frontMindId);
  const target = cleanTarget(ourTool.target);
  switch (tool) {
    case "read_mind":
      if (thisNote) return t("ownAsk.our.read_mind.this");
      return target ? t("ownAsk.our.read_mind.named", { target }) : t("ownAsk.our.read_mind");
    case "propose_changes":
      if (thisNote) return t("ownAsk.our.propose_changes.this");
      return target
        ? t("ownAsk.our.propose_changes.named", { target })
        : t("ownAsk.our.propose_changes");
    case "create_mind":
      return target ? t("ownAsk.our.create_mind.named", { target }) : t("ownAsk.our.create_mind");
    case "check_mind":
    case "check_this_note":
    case "check_mind_yourself":
      if (thisNote) return t("ownAsk.our.check_mind.this");
      return target ? t("ownAsk.our.check_mind.named", { target }) : t("ownAsk.our.check_mind");
    case "read_passages":
      if (target && ourTool.more && ourTool.more > 0) {
        return t(
          ourTool.more === 1
            ? "ownAsk.our.read_passages.more.one"
            : "ownAsk.our.read_passages.more.other",
          { target, count: ourTool.more },
        );
      }
      return target
        ? t("ownAsk.our.read_passages.named", { target })
        : t("ownAsk.our.read_passages");
    case "search":
      return target ? t("ownAsk.our.search.named", { target }) : t("ownAsk.our.search");
    case "ask":
      return t("ownAsk.our.search");
    case "cite":
    case "check_citations":
      return t("ownAsk.our.cite");
    case "show_citation":
      return t("ownAsk.our.show_citation");
    case "list_sorting":
      return t("ownAsk.our.list_sorting");
    case "propose_sorting":
      return t("ownAsk.our.propose_sorting");
    case "list_minds":
      return t("ownAsk.our.list_minds");
    case "report_check":
      return t("ownAsk.our.report_check");
    case "calculate":
    case "run_analysis":
      return t("ownAsk.our.run_analysis");
    case "publish_canvas":
      return t("ownAsk.our.publish_canvas");
    case "update_canvas":
      return t("ownAsk.our.update_canvas");
    case "read_canvas":
      return t("ownAsk.our.read_canvas");
    case "read_request":
      return t("ownAsk.our.read_request");
    case "hand_over_file":
      return target
        ? t("ownAsk.our.hand_over_file.named", { target })
        : t("ownAsk.our.hand_over_file");
    case "save_as_word":
      return target ? t("ownAsk.our.save_as_word.named", { target }) : t("ownAsk.our.save_as_word");
    case "read_deck":
      return target ? t("ownAsk.our.read_deck.named", { target }) : t("ownAsk.our.read_deck");
    case "propose_deck_changes":
      return target
        ? t("ownAsk.our.propose_deck_changes.named", { target })
        : t("ownAsk.our.propose_deck_changes");
  }
}

/** Plain-words ask card heading for one of IncarnaMind's own Tools (#4850). */
export function ourToolFirstLine(
  t: Translate,
  ourTool: NoteActionOurTool,
  agent: string,
  frontMindId?: string,
): string {
  return t("ownAsk.wants.our", { agent, what: ourToolPhrase(t, ourTool, frontMindId) });
}

/** Short title for screen-reader announcements and step rows of our own Tools. */
export function ourToolStepText(
  t: Translate,
  ourTool: NoteActionOurTool,
  tense: "doing" | "did" | "didnt" | "failed" = "doing",
  frontMindId?: string,
): string {
  if (tense === "didnt") {
    return t("ownAsk.didnt.our", { what: ourToolPhrase(t, ourTool, frontMindId) });
  }
  if (tense === "failed") {
    return t("ownAsk.failed.our", { what: ourToolPhrase(t, ourTool, frontMindId) });
  }
  const { tool } = ourTool;
  const target = cleanTarget(ourTool.target);
  if (tool === "read_passages" && target !== "" && ourTool.more && ourTool.more > 0) {
    return t(
      tense === "doing"
        ? "noteAsk.doing.read_passages.oneMore"
        : "noteAsk.did.read_passages.oneMore",
      { first: target, count: ourTool.more, total: ourTool.more + 1 },
    );
  }
  if (tense === "doing") {
    const started = target === "" ? AGENT_STARTED[tool] : undefined;
    return started ? t(started) : t(AGENT_DOING[tool], { summary: target, agent: "" });
  }
  const unnamed = target === "" ? AGENT_DID_ANY[tool] : undefined;
  return unnamed ? t(unnamed) : t(AGENT_DID[tool] as MessageKey, { summary: target, agent: "" });
}

/** Replaces `ourTool.target` with the live Note title when the targeted Note is renamed (#4862). */
export function withLiveNoteTitle(action: NoteAction, liveTitle: string | undefined): NoteAction {
  if (action.kind !== "tool" || !action.ourTool?.mindId || liveTitle === undefined) return action;
  const trimmed = liveTitle.trim();
  if ((action.ourTool.target ?? "") === trimmed) return action;
  const { target: _old, ...rest } = action.ourTool;
  return { ...action, ourTool: trimmed !== "" ? { ...rest, target: trimmed } : rest };
}

/** Tool name plus full input lines shown inside Show details for our own Tools. */
export function ourToolShown(action: NoteAction): string {
  const fields = (action.input ?? []).map(
    ({ name, value }) => `${visible(name)}: ${visible(value)}`,
  );
  return [visible(action.value), ...fields].join("\n");
}

export function titleText(t: Translate, action: NoteAction, frontMindId?: string): string {
  if (action.question) return t("ownAsk.title.question");
  if (action.kind === "web") return t("ownAsk.title.web", { host: visible(action.host ?? "") });
  if (action.kind === "tool") {
    if (action.ourTool) return ourToolPhrase(t, action.ourTool, frontMindId);
    return t("ownAsk.title.tool", { tool: action.value, server: action.server ?? "" });
  }
  if (action.kind === "skill") return t("ownAsk.title.skill", { skill: visible(action.value) });
  return t(`ownAsk.title.${action.kind === "other" ? "command" : action.kind}` as MessageKey);
}

/** The card's first line (#3942): who asks, and the kind of thing it wants to do. */
export function firstLine(
  t: Translate,
  action: NoteAction,
  agent: string,
  frontMindId?: string,
): string {
  if (action.question) return t("ownAsk.wants.question", { agent });
  if (action.kind === "tool" && action.ourTool)
    return ourToolFirstLine(t, action.ourTool, agent, frontMindId);
  if (action.kind === "skill")
    return t("ownAsk.wants.skill", { agent, skill: visible(action.value) });
  return t(`ownAsk.wants.${action.kind === "other" ? "tool" : action.kind}` as MessageKey, {
    agent,
  });
}

/**
 * The thing itself, as its box shows it (#3942): what runs, exactly as it will, every character of
 * it seen; the path or address; a tool's or a skill's inputs, a line each. Null for what the card's
 * lines say.
 */
export function shownOf(action: NoteAction): string | null {
  if (action.kind === "tool" && action.ourTool) return ourToolShown(action);
  if (action.kind === "tool" || action.kind === "skill") {
    if (!action.input?.length) return null;
    return action.input.map(({ name, value }) => `${visible(name)}: ${visible(value)}`).join("\n");
  }
  if (action.kind === "search" || action.kind === "other") return null;
  return visibleExactly(action.value).replace(/\n+$/, "");
}
