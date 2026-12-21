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

/** Plain-words ask card heading for one of IncarnaMind's own Tools (#4850). */
export function ourToolFirstLine(t: Translate, ourTool: NoteActionOurTool, agent: string): string {
  const { tool, thisNote } = ourTool;
  const target = cleanTarget(ourTool.target);
  switch (tool) {
    case "read_mind":
      if (thisNote) return t("ownAsk.wants.our.read_mind.this", { agent });
      return target
        ? t("ownAsk.wants.our.read_mind.named", { agent, target })
        : t("ownAsk.wants.our.read_mind", { agent });
    case "propose_changes":
      if (thisNote) return t("ownAsk.wants.our.propose_changes.this", { agent });
      return target
        ? t("ownAsk.wants.our.propose_changes.named", { agent, target })
        : t("ownAsk.wants.our.propose_changes", { agent });
    case "create_mind":
      return target
        ? t("ownAsk.wants.our.create_mind.named", { agent, target })
        : t("ownAsk.wants.our.create_mind", { agent });
    case "check_mind":
    case "check_this_note":
    case "check_mind_yourself":
      if (thisNote) return t("ownAsk.wants.our.check_mind.this", { agent });
      return target
        ? t("ownAsk.wants.our.check_mind.named", { agent, target })
        : t("ownAsk.wants.our.check_mind", { agent });
    case "read_passages":
      return target
        ? t("ownAsk.wants.our.read_passages.named", { agent, target })
        : t("ownAsk.wants.our.read_passages", { agent });
    case "search":
      return target
        ? t("ownAsk.wants.our.search.named", { agent, target })
        : t("ownAsk.wants.our.search", { agent });
    case "ask":
      return t("ownAsk.wants.our.search", { agent });
    case "cite":
    case "check_citations":
      return t("ownAsk.wants.our.cite", { agent });
    case "show_citation":
      return t("ownAsk.wants.our.show_citation", { agent });
    case "list_sorting":
      return t("ownAsk.wants.our.list_sorting", { agent });
    case "propose_sorting":
      return t("ownAsk.wants.our.propose_sorting", { agent });
    case "list_minds":
      return t("ownAsk.wants.our.list_minds", { agent });
    case "report_check":
      return t("ownAsk.wants.our.report_check", { agent });
    case "calculate":
    case "run_analysis":
      return t("ownAsk.wants.our.run_analysis", { agent });
    case "publish_canvas":
    case "update_canvas":
      return t("ownAsk.wants.our.publish_canvas", { agent });
    case "read_canvas":
      return t("ownAsk.wants.our.read_canvas", { agent });
    case "read_request":
      return t("ownAsk.wants.our.read_request", { agent });
    case "hand_over_file":
      return target
        ? t("ownAsk.wants.our.hand_over_file.named", { agent, target })
        : t("ownAsk.wants.our.hand_over_file", { agent });
    case "save_as_word":
      return target
        ? t("ownAsk.wants.our.save_as_word.named", { agent, target })
        : t("ownAsk.wants.our.save_as_word", { agent });
    case "read_deck":
      return target
        ? t("ownAsk.wants.our.read_deck.named", { agent, target })
        : t("ownAsk.wants.our.read_deck", { agent });
    case "propose_deck_changes":
      return target
        ? t("ownAsk.wants.our.propose_deck_changes.named", { agent, target })
        : t("ownAsk.wants.our.propose_deck_changes", { agent });
  }
}

/** Short title for screen-reader announcements and step rows of our own Tools. */
export function ourToolStepText(
  t: Translate,
  ourTool: NoteActionOurTool,
  tense: "doing" | "did" | "didnt" = "doing",
): string {
  const { tool } = ourTool;
  const target = cleanTarget(ourTool.target);
  if (tense === "doing") {
    const started = target === "" ? AGENT_STARTED[tool] : undefined;
    return started ? t(started) : t(AGENT_DOING[tool], { summary: target, agent: "" });
  }
  const unnamed = target === "" ? AGENT_DID_ANY[tool] : undefined;
  return unnamed ? t(unnamed) : t(AGENT_DID[tool] as MessageKey, { summary: target, agent: "" });
}

/** Tool name plus full input lines shown inside Show details for our own Tools. */
export function ourToolShown(action: NoteAction): string {
  const fields = (action.input ?? []).map(
    ({ name, value }) => `${visible(name)}: ${visible(value)}`,
  );
  return [visible(action.value), ...fields].join("\n");
}

export function titleText(t: Translate, action: NoteAction): string {
  if (action.question) return t("ownAsk.title.question");
  if (action.kind === "web") return t("ownAsk.title.web", { host: visible(action.host ?? "") });
  if (action.kind === "tool") {
    if (action.ourTool) return ourToolStepText(t, action.ourTool, "doing");
    return t("ownAsk.title.tool", { tool: action.value, server: action.server ?? "" });
  }
  if (action.kind === "skill") return t("ownAsk.title.skill", { skill: visible(action.value) });
  return t(`ownAsk.title.${action.kind === "other" ? "command" : action.kind}` as MessageKey);
}

/** The card's first line (#3942): who asks, and the kind of thing it wants to do. */
export function firstLine(t: Translate, action: NoteAction, agent: string): string {
  if (action.question) return t("ownAsk.wants.question", { agent });
  if (action.kind === "tool" && action.ourTool) return ourToolFirstLine(t, action.ourTool, agent);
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
