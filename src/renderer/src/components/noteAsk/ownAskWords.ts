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
  NoteReadBatch,
  NoteRule,
  NoteSuggested,
} from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { isCjk } from "../../../../shared/text";
import type { useT } from "../../i18n";
import { visible } from "../../visibleText";

type Translate = ReturnType<typeof useT>;

/** Stands for a value inside a sentence, so the value can be drawn, or joined, on its own. */
export const SLOT = "\u0000";

const LATIN = /[A-Za-z0-9]/;

/** `before` then `after`, a space between where Chinese meets a Latin letter or a number. */
const spaced = (before: string, after: string) => {
  const left = before.at(-1) ?? "";
  const right = after.charAt(0);
  return (isCjk(left) && LATIN.test(right)) || (LATIN.test(left) && isCjk(right))
    ? `${before} ${after}`
    : `${before}${after}`;
};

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

/** What the step list says of a done call whose name is empty, as an untitled Note's is. */
const AGENT_DID_ANY: Partial<Record<AgentToolName, MessageKey>> = {
  read_mind: "noteAsk.did.read_mind.any",
  search: "noteAsk.did.search.any",
  read_passages: "noteColumn.readDoc.any",
  propose_changes: "noteAsk.did.propose_changes.any",
  create_mind: "noteAsk.did.create_mind.any",
  save_as_word: "noteAsk.did.save_as_word.any",
};

const AGENT_FAILED_NAMED: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages",
  read_mind: "noteColumn.failed.read_mind",
  search: "noteColumn.failed.search",
  propose_changes: "noteColumn.failed.propose_changes",
  create_mind: "noteColumn.failed.create_mind",
  save_as_word: "noteColumn.failed.save_as_word",
};

const AGENT_FAILED_ANY: Partial<Record<AgentToolName, MessageKey>> = {
  read_passages: "noteColumn.failed.read_passages.any",
  read_mind: "noteColumn.failed.read_mind.any",
  search: "noteColumn.failed.search.any",
  propose_changes: "noteColumn.failed.propose_changes.any",
  create_mind: "noteColumn.failed.create_mind.any",
  save_as_word: "noteColumn.failed.save_as_word.any",
  calculate: "noteColumn.failed.run_analysis",
  run_analysis: "noteColumn.failed.run_analysis",
  publish_canvas: "noteColumn.failed.publish_canvas",
  update_canvas: "noteColumn.failed.publish_canvas",
  read_canvas: "noteColumn.failed.read_canvas",
  read_deck: "noteColumn.failed.read_deck",
  propose_deck_changes: "noteColumn.failed.propose_deck_changes",
};

/** Localized label for a multi-Document `read_passages` call, bounded to two names plus the rest (#3977). */
export function readBatchText(
  batch: NoteReadBatch,
  kind: "did" | "doing" | "item",
  t: Translate,
): string {
  const params = {
    first: batch.first,
    second: batch.second,
    count: Math.max(0, batch.total - 2),
    total: batch.total,
  };
  if (kind === "doing") {
    return t(
      batch.total > 2 ? "noteAsk.doing.read_passages.more" : "noteAsk.doing.read_passages.two",
      params,
    );
  }
  if (kind === "item") {
    return t(batch.total > 2 ? "noteColumn.readDoc.more" : "noteColumn.readDoc.two", params);
  }
  return t(
    batch.total > 2 ? "noteAsk.did.read_passages.more" : "noteAsk.did.read_passages.two",
    params,
  );
}

/** What the step list says of a done call: what it named, or plain words when the name is empty. */
export function doneCallText(tool: AgentToolName, summary: string, t: Translate): string {
  const unnamed = summary.trim() === "" ? AGENT_DID_ANY[tool] : undefined;
  return unnamed ? t(unnamed) : t(AGENT_DID[tool], { summary, agent: "" });
}

/** What the step list says of a done tool of the AI's own, by the names its programs give it. */
const OWN_TOOL_DID: ReadonlyMap<string, MessageKey> = new Map([
  ["Agent", "noteColumn.done.helper"],
  ["Task", "noteColumn.done.helper"],
  ["ToolSearch", "noteColumn.done.toolSearch"],
]);

/** What a step says of a tool of the AI's own known only by its name: as it runs, then once done. */
export function ownToolText(name: string, going: boolean, failed: boolean, t: Translate): string {
  if (going) return t("noteAsk.pill.working");
  if (failed) return t("noteColumn.failed.step");
  return t(OWN_TOOL_DID.get(name) ?? "noteColumn.done.ownTool");
}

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
  if (doing.tool === "read_passages" && doing.readBatch) {
    return readBatchText(doing.readBatch, "doing", t);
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

/** Text cut to about `most` characters, its start kept. */
const cut = (text: string, most: number) =>
  text.length <= most ? text : `${text.slice(0, most).trimEnd()} …`;

/** Quote marks inside a name, which could end its quotes early. */
const QUOTES = /[“”]/g;

const codeOf = (mark: string) => `⟨U+${mark.charCodeAt(0).toString(16).toUpperCase()}⟩`;

const list = (language: string, parts: string[]) =>
  new Intl.ListFormat(language, { type: "conjunction" })
    .formatToParts(parts)
    .reduce((said, part) => spaced(said, part.value), "");

/**
 * What a lasting answer covers, listed: in Chinese with 以及 before its last part, not 和, which
 * reads "所有修改和访问…" as one thing done to both (#3988).
 */
const coveredList = (t: Translate, parts: string[]) => {
  if (parts.length < 2) return parts[0] ?? "";
  const [head = "", between = "", tail = ""] = t(
    parts.length === 2 ? "ownAsk.covers.two" : "ownAsk.covers.more",
    { first: SLOT, last: SLOT },
  ).split(SLOT);
  const first = parts.slice(0, -1).join(t("ownAsk.covers.comma"));
  return `${spaced(spaced(spaced(head, first), between), parts.at(-1) ?? "")}${tail}`;
};

const capitalized = (language: string, text: string) =>
  `${text.charAt(0).toLocaleUpperCase(language)}${text.slice(1)}`;

/**
 * A name or path as a card's lines name it (#3942): quoted, with every character that draws nothing
 * shown, so no name can pass for the line's own words or separators; the home folder in words.
 */
const named = (t: Translate, name: string) =>
  name === "~"
    ? t("ownAsk.facts.home")
    : t("ownAsk.what.named", { name: visible(name).replace(QUOTES, codeOf) });

/** A folder as a card names it: the conversation's own, the home folder, or by its whole place. */
const folderWords = (t: Translate, folder: string) =>
  folder === "" ? t("ownAsk.here.folder") : named(t, folder);

/**
 * What a rule covers, as Claude Code's own prompt names it after "don't ask again for": whole, or
 * in a few words (`short`), a long command by its start. A folder or file is named by its whole
 * place either way. A rule for exactly the command asked about is "this command": the card shows it.
 */
function ruleWords(t: Translate, rule: NoteRule, asked: string, short: boolean): string {
  if (rule.kind === "commands") {
    const start = visible(rule.start);
    return t("ownAsk.what.commands", { start: short ? cut(start, 40) : start });
  }
  if (rule.kind === "command") {
    if (asked !== "" && rule.value.trim() === asked.trim()) return t("ownAsk.what.thisCommand");
    const value = visible(rule.value);
    return t("ownAsk.what.command", { value: short ? cut(value, 40) : value });
  }
  if (rule.kind === "site") return visible(rule.host);
  if (rule.kind === "tool") {
    return t("ownAsk.what.tool", { tool: visible(rule.tool), server: visible(rule.server) });
  }
  if (rule.kind === "searches") return t("ownAsk.what.searches");
  if (rule.kind === "files") {
    return t(rule.change ? "ownAsk.what.changes" : "ownAsk.what.reads", {
      folder: folderWords(t, rule.folder),
    });
  }
  if (rule.kind === "file") return t("ownAsk.what.file", { file: named(t, rule.path) });
  return short ? cut(visible(rule.rule), 32) : visible(rule.rule);
}

/** One suggested answer in a few words, ending with where it is kept. */
function suggestedWords(
  t: Translate,
  language: string,
  suggested: NoteSuggested,
  asked: string,
): string {
  if (suggested.kind === "rules") {
    return t(`ownAsk.lasting.rules.${suggested.kept}`, {
      what: list(
        language,
        suggested.rules.map((rule) => ruleWords(t, rule, asked, false)),
      ),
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
        language,
        suggested.folders.map((folder) => folderWords(t, folder)),
      ),
    });
  }
  return t(`ownAsk.lasting.other.${suggested.kept}`, { text: visible(suggested.text) });
}

/** What one suggested answer covers, in a few words (`short`) or whole, without where it is kept. */
function coveredWords(
  t: Translate,
  suggested: NoteSuggested,
  asked: string,
  short = true,
): string[] {
  if (suggested.kind === "rules") {
    return suggested.rules.map((rule) => ruleWords(t, rule, asked, short));
  }
  if (suggested.kind === "mode" && suggested.mode === "acceptEdits")
    return [t("ownAsk.what.edits")];
  if (suggested.kind === "mode") return [t("ownAsk.what.mode", { mode: visible(suggested.mode) })];
  if (suggested.kind === "folders") {
    return suggested.folders.map((folder) =>
      t("ownAsk.what.folders", { what: folderWords(t, folder) }),
    );
  }
  return [short ? cut(visible(suggested.text), 32) : visible(suggested.text)];
}

/** A web page by its site and path, and whether its address carries a query. */
function pageWords(t: Translate, action: NoteAction): string[] {
  try {
    const url = new URL(action.value);
    const page = `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
    return [named(t, page), ...(url.search.length > 1 ? [t("ownAsk.facts.query")] : [])];
  } catch {
    return [named(t, action.host ?? action.value)];
  }
}

/** The parts of a card's second line, in order. */
function partsOf(t: Translate, language: string, action: NoteAction, agent: string): string[] {
  if (action.kind === "write" || action.kind === "change" || action.kind === "read") {
    // A change of several files names each on a line of its own.
    const files = list(
      language,
      action.value.split("\n").map((path) => named(t, path)),
    );
    return [
      action.inFolder && !action.unsure
        ? t("ownAsk.facts.fileIn", { file: files, folder: t("ownAsk.here.folder") })
        : files,
    ];
  }
  if (action.kind === "web") return pageWords(t, action);
  if (action.kind === "other") return [t("ownAsk.facts.uses", { paths: named(t, action.value) })];
  if (action.kind === "search") return [named(t, action.value)];
  if (action.kind === "tool") {
    return [
      t("ownAsk.facts.tool", {
        tool: named(t, action.value),
        server: named(t, action.server ?? ""),
        agent,
      }),
    ];
  }
  return [];
}

/**
 * The card's second line (#3942): only what the ask itself says, never the AI's own words: a file by
 * its whole place; a page's site, path and whether its address carries a query; a tool by its name
 * and server. Null when none, as for a command, which its card shows whole instead.
 */
export function factsWords(
  t: Translate,
  language: string,
  action: NoteAction,
  agent: string,
): string | null {
  const [first, ...rest] = partsOf(t, language, action, agent);
  return first === undefined ? null : [capitalized(language, first), ...rest].join(" · ");
}

/** The order Claude Code's own "don't ask again" names what it applies: its rules first. */
const FIRST: Record<NoteSuggested["kind"], number> = { rules: 0, mode: 1, folders: 2, other: 3 };

const WIDTH: Record<NoteKept, number> = { request: 0, conversation: 1, everywhere: 2 };

/** The words of a lasting answer on its card. */
export interface LastingWords {
  /** The button's words. */
  label: string;
  /** What it covers, in a few words, under the button's short words; null when they say it. */
  covers: string | null;
  /** Everything it grants, each part whole with where it is kept; null when the button says it. */
  grants: string | null;
  /** Whether `grants` says more than the button and `covers` do. */
  more: boolean;
}

/**
 * Claude Code's own "don't ask again", as the card says it (#3942): a change of its mode alone is
 * the button's words; anything else is a short button that says the widest place it keeps what it
 * allows, a line under it saying in a few words what it covers, and every part whole, each with
 * where it is kept, one press away, since the User agrees to what they can read. `asked` is the
 * command the question is about, which a rule for exactly it names as "this command".
 */
export function lastingWords(
  t: Translate,
  language: string,
  suggested: readonly NoteSuggested[],
  asked = "",
): LastingWords {
  const ordered = [...suggested].sort((a, b) => FIRST[a.kind] - FIRST[b.kind]);
  const [only] = ordered;
  if (!only) return { label: "", covers: null, grants: null, more: false };
  if (ordered.length === 1 && only.kind === "mode") {
    return {
      label: suggestedWords(t, language, only, asked),
      covers: null,
      grants: null,
      more: false,
    };
  }
  const widest = ordered.reduce(
    (kept, each) => (WIDTH[each.kept] > WIDTH[kept] ? each.kept : kept),
    only.kept,
  );
  return {
    label: t(`ownAsk.lasting.short.${widest}`),
    covers: t("ownAsk.covers", {
      what: coveredList(
        t,
        ordered.flatMap((each) => coveredWords(t, each, asked)),
      ),
    }),
    grants: ordered
      .map((each, index) => {
        const said = suggestedWords(t, language, each, asked);
        return index === 0 ? said : `${said.charAt(0).toLocaleLowerCase(language)}${said.slice(1)}`;
      })
      .join(t("ownAsk.lasting.then")),
    more:
      ordered.length > 1 ||
      coveredWords(t, only, asked).join() !== coveredWords(t, only, asked, false).join(),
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
