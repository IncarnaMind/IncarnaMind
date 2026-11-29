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
import { type CommandRead, type Program, programsOf } from "./commandPrograms";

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
  if (doing.summary === "" && started) return t(started);
  if (doing.tool === "read_passages" && ask.documentsFound > 1) {
    return t("noteAsk.doing.read_passages.of", {
      n: doing.count,
      total: Math.max(ask.documentsFound, doing.count),
      summary: doing.summary,
    });
  }
  if (doing.tool === "read_passages" && doing.count > 1) {
    return t("noteAsk.doing.read_passages.counted", {
      summary: doing.summary,
      count: doing.count,
    });
  }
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

/** The last part of a folder's or file's path, as a card names it in a few words. */
const nameOf = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path;

/** Text cut to about `most` characters, its start kept. */
const cut = (text: string, most: number) =>
  text.length <= most ? text : `${text.slice(0, most).trimEnd()} …`;

/** A command by its program's name, and "…" for the rest. */
const programOf = (command: string) =>
  `${(programsOf(command).programs[0]?.name ?? command.trim().split(/\s/)[0] ?? "").slice(0, 32)} …`;

/**
 * What a rule covers, as Claude Code's own prompt names it after "don't ask again for": whole, or
 * in a few words (`short`), a folder or file by its name and a long command by its program's. A rule
 * for exactly the command asked about is "this command" either way: the card shows it once.
 */
function ruleWords(t: Translate, rule: NoteRule, asked: string, short: boolean): string {
  if (rule.kind === "commands") {
    const start = visible(rule.start);
    return t("ownAsk.what.commands", {
      start: short && start.length > 40 ? programOf(start) : start,
    });
  }
  if (rule.kind === "command") {
    if (asked !== "" && rule.value.trim() === asked.trim()) return t("ownAsk.what.thisCommand");
    const value = visible(rule.value);
    return t("ownAsk.what.command", {
      value: short ? programOf(value) : value,
    });
  }
  if (rule.kind === "site") return visible(rule.host);
  if (rule.kind === "tool") {
    return t("ownAsk.what.tool", { tool: visible(rule.tool), server: visible(rule.server) });
  }
  if (rule.kind === "searches") return t("ownAsk.what.searches");
  if (rule.kind === "files") {
    const folder =
      rule.folder === ""
        ? t("ownAsk.here.folder")
        : t("ownAsk.what.named", { name: visible(short ? nameOf(rule.folder) : rule.folder) });
    return t(rule.change ? "ownAsk.what.changes" : "ownAsk.what.reads", { folder });
  }
  if (rule.kind === "file") {
    return t("ownAsk.what.file", { file: visible(short ? nameOf(rule.path) : rule.path) });
  }
  return short ? cut(visible(rule.rule), 32) : visible(rule.rule);
}

const list = (language: string, parts: string[]) =>
  new Intl.ListFormat(language, { type: "conjunction" }).format(parts);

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
        suggested.folders.map((folder) =>
          folder === "" ? t("ownAsk.here.folder") : visible(folder),
        ),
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
      t("ownAsk.what.folders", {
        what:
          folder === ""
            ? t("ownAsk.here.folder")
            : t("ownAsk.what.named", { name: visible(short ? nameOf(folder) : folder) }),
      }),
    );
  }
  return [short ? cut(visible(suggested.text), 32) : visible(suggested.text)];
}

/** A folder as the card's second line names it: by its last name, or as the conversation's own. */
function folderWords(t: Translate, folder: string): string {
  if (folder === "") return t("ownAsk.here.folder");
  const name = nameOf(folder);
  return name === "~" ? t("ownAsk.facts.home") : t("ownAsk.facts.folder", { name: visible(name) });
}

/** What a rule the AI suggests says the ask touches, as a verb; nothing for a rule of what runs. */
function touchedWords(t: Translate, rule: NoteRule): string | null {
  if (rule.kind === "files") {
    return t(rule.change ? "ownAsk.facts.changes" : "ownAsk.facts.reads", {
      folder: folderWords(t, rule.folder),
    });
  }
  if (rule.kind === "file") return t("ownAsk.facts.file", { name: visible(nameOf(rule.path)) });
  if (rule.kind === "site") return t("ownAsk.facts.site", { host: visible(rule.host) });
  return null;
}

const programWords = (t: Translate, { name, admin }: Program) =>
  admin ? t("ownAsk.facts.admin", { name: visible(name) }) : visible(name);

/**
 * The programs a command runs: the first two by name, and how many more; or, where some of it runs
 * code its words don't show, the first two and that there is more, since a count would say less.
 */
function runsWords(t: Translate, { programs, unread }: CommandRead): string | null {
  const [first, second] = programs.slice(0, 2).map((each) => programWords(t, each));
  if (first === undefined) return unread ? t("ownAsk.facts.unread") : null;
  return t("ownAsk.facts.runs", {
    programs: unread
      ? second === undefined
        ? t("ownAsk.facts.unreadOne", { first })
        : t("ownAsk.facts.unreadTwo", { first, second })
      : second === undefined
        ? first
        : programs.length === 2
          ? t("ownAsk.facts.two", { first, second })
          : t("ownAsk.facts.many", {
              first,
              second,
              count: programs.length - 2,
              total: programs.length,
            }),
  });
}

/** A file by its name and the folder it is in. */
function fileWords(t: Translate, action: NoteAction): string {
  const file = visible(nameOf(action.value));
  const parent = action.value.replace(/[\\/]+$/, "").replace(/[\\/]?[^\\/]*$/, "");
  // Where a file leads can't be told, it isn't said to be in a folder either.
  if ((parent === "" && !action.inFolder) || action.unsure) return file;
  return t("ownAsk.facts.fileIn", { file, folder: folderWords(t, parent) });
}

/**
 * The card's second line (#3942): only what the ask itself says, never the AI's own words nor what
 * the card would guess of it. For a command, the programs its words run, that some of it can't be
 * read here where so, and the folders, files and sites the AI's suggested answers, the path it asks
 * about and the folder it runs in name; for a file its name and folder; a page's site; a tool's name
 * and server. Null when there is none.
 */
export function factsWords(
  t: Translate,
  language: string,
  action: NoteAction,
  suggested: readonly NoteSuggested[],
  agent: string,
): string | null {
  const verbs: string[] = [];
  const add = (part: string | null) => {
    if (part !== null && !verbs.includes(part)) verbs.push(part);
  };
  if (action.kind === "command") {
    if (action.codeMode) add(t("ownAsk.facts.code"));
    else add(runsWords(t, programsOf(action.value)));
    const touched = suggested.flatMap((each) =>
      each.kind === "rules"
        ? each.rules.map((rule) => touchedWords(t, rule))
        : each.kind === "folders"
          ? each.folders.map((folder) =>
              t("ownAsk.facts.worksIn", { folder: folderWords(t, folder) }),
            )
          : [],
    );
    for (const part of touched) add(part);
    if (!touched.some((part) => part !== null) && action.blocked !== undefined) {
      add(t("ownAsk.facts.uses", { name: visible(nameOf(action.blocked)) }));
    }
    if (action.folder !== undefined) {
      add(t("ownAsk.facts.in", { folder: folderWords(t, action.folder) }));
    }
    if (action.host !== undefined) add(t("ownAsk.facts.site", { host: visible(action.host) }));
    const [first, ...rest] = verbs;
    if (first === undefined) return null;
    return [`${first.charAt(0).toLocaleUpperCase(language)}${first.slice(1)}`, ...rest].join(" · ");
  }
  if (action.kind === "write" || action.kind === "change" || action.kind === "read") {
    return fileWords(t, action);
  }
  if (action.kind === "web") return action.host ? visible(action.host) : null;
  if (action.kind === "other") {
    const said = t("ownAsk.facts.uses", { name: visible(action.value) });
    return `${said.charAt(0).toLocaleUpperCase(language)}${said.slice(1)}`;
  }
  if (action.kind === "search") return t("ownAsk.what.named", { name: visible(action.value) });
  if (action.kind === "tool") {
    return t("ownAsk.facts.tool", {
      tool: visible(action.value),
      server: visible(action.server ?? ""),
      agent,
    });
  }
  return null;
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
      what: list(
        language,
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
