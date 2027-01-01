import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { Document } from "../../../../core/api";
import { translate } from "../../../../shared/i18n";
import {
  lineKey,
  looksLikeLabel,
  MAX_SPEAKER_NAME,
  nameOf,
  type SpeakerChoice,
  speakerName,
  speakerOf,
  speakersIn,
  type TranscriptLine,
  withSpeakerChosen,
} from "../../../../shared/speakers";
import { inviteNames } from "../../calendarWords";
import { useT } from "../../i18n";
import type { WordsInLine } from "../../lineNames";
import { useNoteEvent } from "../../noteEvents";
import { clearRefusedDraft, keepRefusedDraft, refusedDraft } from "../../refusedDraft";
import { type SpeakersStep, useAppStore } from "../../store";
import { CheckLineIcon, PlusLineIcon } from "../icons";
import { ProblemMark } from "../ProblemLine";
import { menuFrameClass, menuItemClass, menuRuleClass, menuTitleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";

const sameWords = (a: string, b: string) =>
  a.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase() ===
  b.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase();

/** A Speaker there is, typed as the interface words them in English or Chinese ("Me", "我"). */
const typedSpeaker = (typed: string, labels: readonly string[]) =>
  labels.find((label) =>
    [
      label,
      speakerName(label, (key, params) => translate("en", key, params)),
      speakerName(label, (key, params) => translate("zh-CN", key, params)),
    ].some((words) => sameWords(typed, words)),
  ) ?? null;

function initialsOf(name: string): string {
  const words = name.split(/\s+/u).filter(Boolean);
  return words
    .map((word) => [...word][0] ?? "")
    .join("")
    .slice(0, 2)
    .toLocaleUpperCase();
}

/**
 * Who speaks a turn of a saved Meeting's Transcript (#138), as the prototype's speaker menu has it:
 * the turn's Speaker is a button, and its menu lists the User ("Me") and every Speaker its lines
 * are by now, "New speaker…" to name someone else, and "Apply to all" for every line by the turn's
 * Speaker. A choice applies at once, with one Undo. F2 on a line of the turn and ⌘K open it too.
 */
export function SpeakerMenu({
  document,
  lines,
  turn,
  rest = null,
}: {
  document: Document;
  lines: readonly TranscriptLine[];
  /** The lines it says who speaks: a turn's, all one Speaker's. */
  turn: readonly TranscriptLine[];
  /**
   * The line was just split off another (#138): the menu opens by itself to ask who speaks it,
   * and the choice completes the split's step. `done` once it closes, chosen or not.
   */
  rest?: { step: SpeakersStep; done(): void } | null;
}) {
  const t = useT();
  const menu = usePopoverMenu();
  const [all, setAll] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [refused, setRefused] = useState<string | null>(null);
  const refusedId = useId();
  const field = useRef<HTMLInputElement>(null);
  const { speakers } = document;
  const line = turn[0] ?? { startMs: 0, label: "" };
  const now = speakerOf(speakers, line.startMs, line.label);
  const saved = nameOf(speakers, now) ?? now;
  const draftKey = `speaker:${document.id}:${lineKey(line.startMs, line.label)}`;
  const named = (label: string) => nameOf(speakers, label) ?? speakerName(label, t);
  // The calendar event's people, when the Meeting came from one (#190): the User is "Me".
  const invite = useNoteEvent(menu.open ? document.meetingMindId : null);
  const invited = inviteNames(
    invite?.attendees ?? [],
    speakersIn(speakers, lines).map((label) => named(label)),
  );

  const asking = useRef(false);
  const wasOpen = useRef(false);
  // The line the User was on when the menu opened (F2, ⌘K): the focus goes back to it.
  const returnTo = useRef<HTMLElement | null>(null);
  const { show } = menu;
  useEffect(() => {
    if (!rest) return;
    asking.current = true;
    show();
  }, [rest, show]);
  useEffect(() => {
    if (menu.open) {
      wasOpen.current = true;
      return;
    }
    setAll(false);
    setNaming(false);
    setName("");
    setRefused(null);
    // Only once it has closed: it is still to open when it is first asked to.
    if (!wasOpen.current) return;
    wasOpen.current = false;
    if (asking.current) {
      asking.current = false;
      rest?.done();
    }
  }, [menu.open, rest]);
  useEffect(() => {
    if (naming) {
      field.current?.focus();
      if (refusedDraft(draftKey, saved) !== undefined) field.current?.select();
    }
  }, [naming, draftKey, saved]);

  const choose = (choice: SpeakerChoice) => {
    menu.close();
    // Back on the line the User was on, else the turn's first, so the arrow keys go on from there.
    (
      (returnTo.current?.isConnected ? returnTo.current : null) ??
      menu.buttonProps.ref.current
        ?.closest<HTMLElement>("[data-turn]")
        ?.querySelector<HTMLElement>("[data-line]")
    )?.focus();
    const next = withSpeakerChosen(speakers, lines, turn, choice, all);
    if (JSON.stringify(next) === JSON.stringify(speakers ?? { labels: {}, lines: {} })) return;
    const typed = "name" in choice ? choice.name : nameOf(next, choice.label);
    const label = "label" in choice ? choice.label : now;
    const key = all ? "transcript.speaker.allSet" : "transcript.speaker.set";
    const said: WordsInLine = (t, cut) => t(key, { name: cut(typed ?? speakerName(label, t)) });
    const work: Promise<SpeakersStep | null | boolean> =
      rest && asking.current
        ? rest.step.amend(next)
        : useAppStore.getState().setTranscriptSpeakers(document.id, next, said);
    void (naming ? keepRefusedDraft(draftKey, name, saved, work) : work).catch(
      useAppStore.getState().reportError,
    );
  };

  const onNameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") clearRefusedDraft(draftKey);
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const typed = name.trim();
    if (typed === "") return;
    // A label's words pick that Speaker, "我" the User; a label nobody has isn't a name.
    const label = typedSpeaker(typed, speakersIn(speakers, lines));
    if (label) choose({ label });
    else if (looksLikeLabel(typed)) setRefused(typed);
    else choose({ name: typed });
  };

  return (
    <>
      <button
        {...menu.buttonProps}
        onClickCapture={() => {
          returnTo.current =
            globalThis.document.activeElement?.closest<HTMLElement>("[data-line]") ?? null;
        }}
        type="button"
        tabIndex={-1}
        data-testid="transcript-speaker"
        data-speaker-button=""
        data-quote-skip=""
        title={t("transcript.speaker.change")}
        className="transcript-speaker transcript-speaker-button"
      >
        {named(now)}
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t(rest ? "transcript.speaker.whoRest" : "transcript.speaker.who")}
        data-testid="speaker-menu"
        data-quote-skip=""
        className={`${menuFrameClass} w-[250px] max-w-[calc(100vw-16px)]`}
      >
        {menu.open && (
          <>
            <p className={menuTitleClass}>
              {t(rest ? "transcript.speaker.whoRest" : "transcript.speaker.who")}
            </p>
            {speakersIn(speakers, lines).map((label) => (
              <button
                key={label}
                type="button"
                role="menuitemradio"
                aria-checked={label === now}
                data-testid="speaker-choice"
                data-speaker={label}
                title={named(label)}
                onClick={() => choose({ label })}
                className={`${menuItemClass} pl-1.5`}
              >
                <span
                  aria-hidden="true"
                  className="speaker-initials"
                  data-initials={initialsOf(named(label))}
                />
                <span className="min-w-0 flex-1 truncate">{named(label)}</span>
                {label === now && <CheckLineIcon className="shrink-0 text-accent" />}
              </button>
            ))}
            {invited.length > 0 && (
              <>
                <p className={menuTitleClass}>{t("calendars.fromInvite")}</p>
                {invited.map((name) => (
                  <button
                    key={name}
                    type="button"
                    role="menuitem"
                    data-testid="speaker-invitee"
                    title={name}
                    onClick={() => choose({ name })}
                    className={`${menuItemClass} pl-1.5`}
                  >
                    <span
                      aria-hidden="true"
                      className="speaker-initials"
                      data-initials={initialsOf(name)}
                    />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                  </button>
                ))}
              </>
            )}
            {naming ? (
              <div className="px-1.5 py-1">
                <input
                  ref={field}
                  data-testid="speaker-name"
                  aria-label={t("transcript.speaker.new")}
                  placeholder={t("transcript.speaker.name")}
                  spellCheck={false}
                  maxLength={MAX_SPEAKER_NAME}
                  value={name}
                  aria-invalid={refused !== null || undefined}
                  aria-describedby={refused === null ? undefined : refusedId}
                  onChange={(event) => {
                    setName(event.target.value);
                    setRefused(null);
                  }}
                  onKeyDown={onNameKey}
                  className="h-7 w-full rounded-md border border-rule bg-sheet px-2 text-ui text-ink outline-none placeholder:text-ink-placeholder focus-visible:border-accent"
                />
                {refused !== null && (
                  <p
                    id={refusedId}
                    role="alert"
                    data-testid="speaker-name-refused"
                    className="m-0 pt-1 text-small leading-[18px] text-ink"
                  >
                    <ProblemMark />
                    {t("error.transcript.speakerNameIsLabel", { name: refused })}
                  </p>
                )}
              </div>
            ) : (
              <button
                type="button"
                role="menuitem"
                data-testid="speaker-new"
                onClick={() => {
                  setName(refusedDraft(draftKey, saved) ?? "");
                  setNaming(true);
                }}
                className={`${menuItemClass} pl-1.5`}
              >
                <span aria-hidden="true" className="speaker-initials bg-transparent">
                  <PlusLineIcon />
                </span>
                {t("transcript.speaker.new")}
              </button>
            )}
            <hr className={menuRuleClass} />
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={all}
              data-testid="speaker-all"
              onClick={() => setAll((on) => !on)}
              className={`${menuItemClass} pl-2`}
            >
              <span className="min-w-0 flex-1">
                <span className="block">{t("transcript.speaker.all")}</span>
                <span className="block text-small leading-[18px] text-ink-meta">
                  {t("transcript.speaker.allHint")}
                </span>
              </span>
              <span className="switch" data-on={all || undefined} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </>
  );
}
