/**
 * The words of the answers a question of the User's own AI offers on its card (#3653) and of the
 * AI a file there steers, and of what the line above the input says it does with a tool of its own
 * (#3762).
 */
import type {
  AgentToolName,
  NoteAction,
  NoteDoing,
  NoteKept,
  NoteRule,
  NoteSuggested,
} from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import type { useT } from "../../i18n";
import { visible } from "../../visibleText";

type Translate = ReturnType<typeof useT>;

/** What the working line says of each IncarnaMind Tool while it runs, with `{summary}` where named. */
export const AGENT_DOING: Record<AgentToolName, MessageKey> = {
  search: "noteAsk.doing.search",
  read_passages: "noteAsk.doing.read_passages",
  cite: "noteAsk.doing.cite",
  check_citations: "noteAsk.doing.cite",
  show_citation: "noteAsk.doing.show_citation",
  list_sorting: "noteAsk.doing.list_sorting",
  propose_sorting: "noteAsk.doing.propose_sorting",
  list_minds: "noteAsk.doing.list_minds",
  read_mind: "noteAsk.doing.read_mind",
  ask: "noteAsk.doing.search.any",
  propose_changes: "noteAsk.doing.propose_changes",
  create_mind: "noteAsk.doing.create_mind",
  check_mind: "noteAsk.doing.check_mind",
  check_mind_yourself: "noteAsk.doing.check_mind",
  report_check: "noteAsk.doing.report_check",
  calculate: "noteAsk.doing.run_analysis",
  run_analysis: "noteAsk.doing.run_analysis",
  publish_canvas: "noteAsk.doing.publish_canvas",
  read_canvas: "noteAsk.doing.read_canvas",
  update_canvas: "noteAsk.doing.publish_canvas",
  read_request: "noteAsk.doing.read_request",
  hand_over_file: "noteAsk.doing.hand_over_file",
  save_as_word: "noteAsk.doing.save_as_word",
  read_deck: "noteAsk.doing.read_deck",
  propose_deck_changes: "noteAsk.doing.propose_deck_changes",
};

/** What the working line says of a call as it starts, before it names what it reads or writes. */
export const AGENT_STARTED: Partial<Record<AgentToolName, MessageKey>> = {
  read_mind: "noteAsk.doing.read_mind.any",
  search: "noteAsk.doing.search.any",
  read_passages: "noteAsk.doing.read_passages.any",
  propose_changes: "noteAsk.doing.propose_changes.any",
  create_mind: "noteAsk.doing.create_mind.any",
  save_as_word: "noteAsk.doing.save_as_word.any",
  hand_over_file: "noteAsk.doing.hand_over_file.any",
};

/** What the conversation step list says of each IncarnaMind Tool once it is done. */
export const AGENT_DID: Record<AgentToolName, MessageKey> = {
  search: "noteAsk.did.search",
  read_passages: "noteAsk.did.read_passages",
  cite: "noteAsk.did.cite",
  check_citations: "noteAsk.did.cite",
  show_citation: "noteAsk.did.show_citation",
  list_sorting: "noteAsk.did.list_sorting",
  propose_sorting: "noteAsk.did.propose_sorting",
  list_minds: "noteAsk.did.list_minds",
  read_mind: "noteAsk.did.read_mind",
  ask: "noteAsk.did.ask",
  propose_changes: "noteAsk.did.propose_changes",
  create_mind: "noteAsk.did.create_mind",
  check_mind: "noteAsk.did.check_mind",
  check_mind_yourself: "noteAsk.did.check_mind",
  report_check: "noteAsk.did.report_check",
  calculate: "noteAsk.did.run_analysis",
  run_analysis: "noteAsk.did.run_analysis",
  publish_canvas: "noteAsk.did.publish_canvas",
  read_canvas: "noteAsk.did.read_canvas",
  update_canvas: "noteAsk.did.publish_canvas",
  read_request: "noteAsk.did.read_request",
  hand_over_file: "noteAsk.did.hand_over_file",
  save_as_word: "noteAsk.did.save_as_word",
  read_deck: "noteAsk.did.read_deck",
  propose_deck_changes: "noteAsk.did.propose_deck_changes",
};

const AGENT_FAILED_NAMED: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages",
  read_mind: "noteColumn.failed.read_mind",
  search: "noteColumn.failed.search",
  propose_changes: "noteColumn.failed.propose_changes",
  create_mind: "noteColumn.failed.create_mind",
  save_as_word: "noteColumn.failed.save_as_word",
  hand_over_file: "noteColumn.failed.hand_over_file",
};

const AGENT_FAILED_ANY: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages.any",
  read_mind: "noteColumn.failed.read_mind.any",
  search: "noteColumn.failed.search.any",
  propose_changes: "noteColumn.failed.propose_changes.any",
  create_mind: "noteColumn.failed.create_mind.any",
  save_as_word: "noteColumn.failed.save_as_word.any",
  hand_over_file: "noteColumn.failed.hand_over_file.any",
  calculate: "noteColumn.failed.run_analysis",
  run_analysis: "noteColumn.failed.run_analysis",
  publish_canvas: "noteColumn.failed.publish_canvas",
  update_canvas: "noteColumn.failed.publish_canvas",
  read_canvas: "noteColumn.failed.read_canvas",
  read_deck: "noteColumn.failed.read_deck",
  propose_deck_changes: "noteColumn.failed.propose_deck_changes",
};

/** Plain localized wording when an IncarnaMind Tool call failed or could not read a Document. */
export function failedCallText(tool: AgentToolName, summary: string, t: Translate): string {
  const named = summary !== "" ? AGENT_FAILED_NAMED[tool] : undefined;
  if (named) return t(named, { summary });
  const fallback = AGENT_FAILED_ANY[tool];
  if (fallback) return t(fallback);
  if (summary !== "") return t("noteColumn.failed.named", { summary });
  return t("noteColumn.failed.step");
}

const DOING: Record<NoteAction["kind"], MessageKey> = {
  command: "noteAsk.doing.own.command",
  write: "noteAsk.doing.own.write",
  change: "noteAsk.doing.own.change",
  read: "noteAsk.doing.own.read",
  web: "noteAsk.doing.own.web",
  search: "noteAsk.doing.own.search",
  tool: "noteAsk.doing.own.tool",
  skill: "noteAsk.doing.own.skill",
  other: "noteAsk.pill.working",
};

/**
 * What the line above a Note's input says while the User's AI does something with a tool of its
 * own: the kind of thing, in plain words. The command, path, address, server or tool it names is
 * the conversation's and its question card's to show, whole (#3762).
 */
export const ownDoingWords = (t: Translate, action: NoteAction): string => t(DOING[action.kind]);

/**
 * Why a request that has answered still works: a command it left running in the background, which
 * Stop ends (#3903); otherwise a plain working line.
 */
export const backgroundWords = (
  t: Translate,
  doing: Extract<NoteDoing, { kind: "background" }>,
): string => t(doing.command ? "noteAsk.pill.background.command" : "noteAsk.pill.working");

/** What a running request is doing, as a plain localized step label, never raw text or internals. */
export function doingOf(
  ask: { doing: NoteDoing | null; quiet: boolean; agent: string; documentsFound: number },
  t: Translate,
): string {
  const { doing } = ask;
  if (doing?.kind === "background") return backgroundWords(t, doing);
  if (ask.quiet) return t("noteAsk.pill.quiet", { agent: ask.agent });
  if (doing?.kind === "own") return ownDoingWords(t, doing.action);
  if (doing === null) return t("noteAsk.pill.working");
  if (doing.kind === "thinking") return t("noteAsk.pill.thinking");
  if (doing.kind === "compacting") return t("noteAsk.pill.compacting");
  if (doing.kind === "writing") {
    const started = AGENT_STARTED[doing.tool];
    return started ? t(started) : t(AGENT_DOING[doing.tool], { summary: "", agent: ask.agent });
  }
  if (doing.kind === "quoting") return t("noteAsk.doing.cite.from", { document: doing.document });
  if (doing.kind === "said") return t("noteAsk.doing.reply");
  const key = AGENT_DOING[doing.tool];
  const started = AGENT_STARTED[doing.tool];
  if (doing.tool === "read_passages" && doing.count > 1) {
    return t("noteColumn.readingDocs", { count: doing.count });
  }
  if (doing.summary === "" && started) return t(started);
  return t(key, { summary: doing.summary, agent: ask.agent });
}

const STEERED: Record<NonNullable<NoteAction["steers"]>, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/**
 * What a card says of a file one of the command-line AIs reads as its own: the AI it steers, by
 * whose file it is, which may not be the AI asking.
 */
export const steersWords = (t: Translate, agent: NonNullable<NoteAction["steers"]>): string =>
  t("ownAsk.steers", { agent: STEERED[agent] });

/** What a rule covers, as Claude Code's own prompt names it after "don't ask again for". */
function ruleWords(t: Translate, rule: NoteRule): string {
  if (rule.kind === "commands") return t("ownAsk.what.commands", { start: visible(rule.start) });
  if (rule.kind === "command") return t("ownAsk.what.command", { value: visible(rule.value) });
  if (rule.kind === "site") return visible(rule.host);
  if (rule.kind === "tool") {
    return t("ownAsk.what.tool", { tool: visible(rule.tool), server: visible(rule.server) });
  }
  if (rule.kind === "searches") return t("ownAsk.what.searches");
  if (rule.kind === "files") {
    const folder = rule.folder === "" ? t("ownAsk.here.folder") : visible(rule.folder);
    return t(rule.change ? "ownAsk.what.changes" : "ownAsk.what.reads", { folder });
  }
  if (rule.kind === "file") return t("ownAsk.what.file", { file: visible(rule.path) });
  return visible(rule.rule);
}

/** One suggested answer in a few words, ending with where it is kept. */
function suggestedWords(t: Translate, language: string, suggested: NoteSuggested): string {
  const list = (parts: string[]) =>
    new Intl.ListFormat(language, { type: "conjunction" }).format(parts);
  if (suggested.kind === "rules") {
    return t(`ownAsk.lasting.rules.${suggested.kept}`, {
      what: list(suggested.rules.map((rule) => ruleWords(t, rule))),
    });
  }
  if (suggested.kind === "mode" && suggested.mode === "acceptEdits") {
    return t(`ownAsk.lasting.edits.${suggested.kept}`);
  }
  if (suggested.kind === "mode") {
    return t(`ownAsk.lasting.mode.${suggested.kept}`, { mode: visible(suggested.mode) });
  }
  if (suggested.kind === "folders") {
    return t(`ownAsk.lasting.folders.${suggested.kept}`, {
      what: list(
        suggested.folders.map((folder) =>
          folder === "" ? t("ownAsk.here.folder") : visible(folder),
        ),
      ),
    });
  }
  return t(`ownAsk.lasting.other.${suggested.kept}`, { text: visible(suggested.text) });
}

/** The order Claude Code's own "don't ask again" names what it applies: its rules first. */
const FIRST: Record<NoteSuggested["kind"], number> = { rules: 0, mode: 1, folders: 2, other: 3 };

const WIDTH: Record<NoteKept, number> = { request: 0, conversation: 1, everywhere: 2 };

/**
 * Claude Code's own "don't ask again", as the card says it: one thing it grants is the button's
 * words; several are a short button that says the widest place it keeps them, and every one of
 * them, each with where it is kept, in a line under it, never cut, since the User agrees to what
 * they read.
 */
export function lastingWords(
  t: Translate,
  language: string,
  suggested: readonly NoteSuggested[],
): { label: string; grants: string | null } {
  const ordered = [...suggested].sort((a, b) => FIRST[a.kind] - FIRST[b.kind]);
  const [only] = ordered;
  if (!only) return { label: "", grants: null };
  if (ordered.length === 1) return { label: suggestedWords(t, language, only), grants: null };
  const widest = ordered.reduce(
    (kept, each) => (WIDTH[each.kept] > WIDTH[kept] ? each.kept : kept),
    only.kept,
  );
  return {
    label: t(`ownAsk.lasting.short.${widest}`),
    grants: ordered
      .map((each, index) => {
        const said = suggestedWords(t, language, each);
        return index === 0 ? said : `${said.charAt(0).toLocaleLowerCase(language)}${said.slice(1)}`;
      })
      .join(t("ownAsk.lasting.then")),
  };
}

/**
 * Whether words the AI said while it worked are the reply's own, or one of the results the reply
 * joins (#3897), each set apart by a blank line.
 */
export const saidInReply = (said: string, reply: string): boolean => {
  const words = said.trim();
  return words !== "" && reply !== "" && `\n\n${reply}`.includes(`\n\n${words}`);
};

/**
 * The modes of the AI's own that ask nothing (#3653): Claude Code's auto mode and the one that skips
 * every question, Codex's, and OpenCode ("never") when write, edit or shell runs unasked.
 */
export const ASKS_NOTHING: ReadonlySet<string> = new Set([
  "auto",
  "bypassPermissions",
  // Codex's approval policy (reused by OpenCode when write, edit or shell runs unasked), Codex's
  // full access, and a reviewer of its own that decides in the User's place.
  "never",
  "dangerFullAccess",
  "auto_review",
  "guardian_subagent",
]);
