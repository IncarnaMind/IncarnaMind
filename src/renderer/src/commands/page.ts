import { allOrigins, conversationOrigin } from "../../../shared/blockOrigins";
import { everyCheckResultOf, setEveryCheckResult } from "../../../shared/everyCheckResult";
import { countShownOf, setCountShown } from "../../../shared/mindWordCount";
import { openOrigin } from "../editor/originActions";
import { hiddenForOwnAiNow } from "../ownAiPanel";
import { useShownPages } from "../shownPages";
import { useAppStore } from "../store";
import type { Command, CommandContext } from "./registry";
import { mindLiveShown, onlyOne } from "./targets";

const pageShown = (ctx: CommandContext) => {
  const mindId = mindLiveShown(ctx);
  return mindId ? (useShownPages.getState()[mindId] ?? null) : null;
};

/** The chat the note in view came from (#1940), while it is open: a Mind not open has no copy to read it from. */
const chatShown = (ctx: CommandContext) => {
  const doc = pageShown(ctx);
  return doc ? conversationOrigin(allOrigins(doc)) : null;
};

export const pageCommands: readonly Command[] = [
  {
    id: "mind.openChat",
    label: "note.chat",
    group: "open",
    // Opening the conversation changes nothing.
    reversible: true,
    when: (ctx) => !hiddenForOwnAiNow() && onlyOne(ctx) && chatShown(ctx) !== null,
    run: (ctx) => {
      const origin = chatShown(ctx);
      if (origin) void openOrigin(origin);
    },
  },
  {
    id: "mind.countShown",
    label: (ctx, t) => {
      const doc = pageShown(ctx);
      return t(doc && countShownOf(doc) ? "page.countHidden.command" : "page.countShown.command");
    },
    keywords: ["page.countShown.keywords"],
    group: "main",
    // Run again, it switches back; the Mind's text doesn't change.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && pageShown(ctx) !== null,
    run: (ctx) => {
      const doc = pageShown(ctx);
      if (doc) setCountShown(doc, !countShownOf(doc));
    },
  },
  {
    id: "mind.everyCheckResult",
    label: (ctx, t) => {
      const doc = pageShown(ctx);
      return t(
        doc && everyCheckResultOf(doc)
          ? "checks.everyResult.hide.command"
          : "checks.everyResult.show.command",
      );
    },
    keywords: ["checks.everyResult.keywords"],
    group: "main",
    // Run again, it switches back; the Note's text doesn't change.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && pageShown(ctx) !== null,
    run: (ctx) => {
      const doc = pageShown(ctx);
      if (doc) setEveryCheckResult(doc, !everyCheckResultOf(doc));
    },
  },
  {
    id: "mind.citationNumbers",
    label: (_ctx, t) =>
      t(citationNumbersShown() ? "citation.numbers.hide" : "citation.numbers.show"),
    keywords: ["citation.numbers.keywords"],
    group: "main",
    // Run again, it switches back; no Note's text changes.
    reversible: true,
    when: (ctx) => onlyOne(ctx) && pageShown(ctx) !== null,
    run: () => toggleCitationNumbers(),
  },
];

/** Whether every Note shows its Citations' numbered chips (#4155): the User's setting, off by default. */
export const citationNumbersShown = (): boolean =>
  useAppStore.getState().settings?.user.citationNumbers === true;

export const toggleCitationNumbers = (): Promise<void> =>
  useAppStore.getState().updateSettings({ user: { citationNumbers: !citationNumbersShown() } });
