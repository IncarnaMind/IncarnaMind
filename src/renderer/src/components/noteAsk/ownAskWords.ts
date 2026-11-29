/**
 * The words of the answers a question of the User's own AI offers on its card (#3653) and of the
 * AI a file there steers, and of what the line above the input says it does with a tool of its own
 * (#3762).
 */
import type { NoteAction, NoteKept, NoteRule, NoteSuggested } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import type { useT } from "../../i18n";
import { visible } from "../../visibleText";

type Translate = ReturnType<typeof useT>;

const DOING: Record<NoteAction["kind"], MessageKey> = {
  command: "noteAsk.doing.own.command",
  write: "noteAsk.doing.own.write",
  change: "noteAsk.doing.own.change",
  read: "noteAsk.doing.own.read",
  web: "noteAsk.doing.own.web",
  search: "noteAsk.doing.own.search",
  tool: "noteAsk.doing.own.tool",
  skill: "noteAsk.doing.own.skill",
  other: "noteAsk.doing.own.tool",
};

/**
 * What the line above a Note's input says while the User's AI does something with a tool of its
 * own: the kind of thing, in plain words. The command, path, address, server or tool it names is
 * the conversation's and its question card's to show, whole (#3762).
 */
export const ownDoingWords = (t: Translate, action: NoteAction): string => t(DOING[action.kind]);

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
 * every question, Codex's, and OpenCode when none of write, edit, shell or webfetch asks.
 */
export const ASKS_NOTHING: ReadonlySet<string> = new Set([
  "auto",
  "bypassPermissions",
  // Codex's approval policy, its full access, and a reviewer of its own that decides in the
  // User's place.
  "never",
  "dangerFullAccess",
  "auto_review",
  "guardian_subagent",
  // OpenCode's compiled permissions allow write, edit, shell and webfetch without asking.
  "opencode_unasked",
]);
