import type { ReactNode } from "react";
import { mindName } from "../../../../shared/naming";
import { dismissAgentNote } from "../../agentNotes";
import { useT } from "../../i18n";
import { showWaitingChanges } from "../../mindChanges";
import { useNamedChanges } from "../../namedChanges";
import type { NoteAsk } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import type { LiveTurnWaiting } from "./liveWaiting";

type Translate = ReturnType<typeof useT>;

/** The other Notes it wrote, or left changes waiting in: the one in front has them before the User. */
export const elsewhereOf = (ask: NoteAsk, mindId: string) => ({
  made: ask.made.filter((each) => each.mindId !== mindId),
  waiting: ask.waiting.filter((each) => each.mindId !== mindId),
});

export const openNote = (mindId: string) => {
  dismissAgentNote(mindId);
  useAppStore.getState().openMind(mindId);
};

export const liveMindTitle = (
  minds: readonly { id: string; title: string; autoTitle: string }[],
  mindId: string,
  fallback: string,
  t: Translate,
) => {
  const live = minds.find((each) => each.id === mindId);
  return (live && mindName(live)) || fallback || t("mind.untitled");
};

/** A sentence of the line, with the Note it names as a button that opens it. */
function Naming({
  said,
  title,
  onOpen,
}: {
  said: (title: string) => string;
  title: string;
  onOpen(): void;
}) {
  const [before = "", after = ""] = said("\u0000").split("\u0000");
  return (
    <span>
      {before}
      <button
        type="button"
        data-testid="note-ask-open-note"
        onClick={onOpen}
        className="note-ask-pill-name"
      >
        {title}
      </button>
      {after}
    </span>
  );
}

/** What the AI did, in IncarnaMind's words, for a reply that says nothing of it. */
export function Facts({
  ask,
  mindId,
  liveWaiting,
}: {
  ask: NoteAsk;
  mindId: string;
  liveWaiting: LiveTurnWaiting;
}) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const { made } = elsewhereOf(ask, mindId);
  const named = useNamedChanges((state) => (ask.turnId ? state.byTurn[ask.turnId] : undefined));
  const changed =
    ask.changed === 1 && named
      ? t(named.added ? "noteAsk.done.added.named" : "noteAsk.done.changed.named", {
          start: named.start,
        })
      : t(ask.changed === 1 ? "noteAsk.done.changed.one" : "noteAsk.done.changed.other", {
          count: ask.changed,
        });
  const did: ReactNode[] = [
    ...(ask.changed > 0 ? [changed] : []),
    ...liveWaiting.open.map((each) =>
      each.here ? (
        <span key={`waiting-${each.mindId}`}>
          {t(each.count === 1 ? "noteAsk.done.waitingHere.one" : "noteAsk.done.waitingHere.other", {
            count: each.count,
          })}
        </span>
      ) : (
        <Naming
          key={`waiting-${each.mindId}`}
          said={(title) =>
            t(each.count === 1 ? "noteAsk.done.waiting.one" : "noteAsk.done.waiting.other", {
              count: each.count,
              title,
            })
          }
          title={liveMindTitle(minds, each.mindId, each.title, t)}
          onOpen={() => showWaitingChanges(each.mindId)}
        />
      ),
    ),
    ...made.map((each) => (
      <Naming
        key={`made-${each.mindId}`}
        said={(title) => t("noteAsk.done.wrote", { title })}
        title={liveMindTitle(minds, each.mindId, each.title, t)}
        onOpen={() => openNote(each.mindId)}
      />
    )),
  ];
  return (
    <span data-testid="note-ask-facts" className="note-ask-pill-text note-ask-pill-reply">
      {did.length > 0
        ? did.flatMap((each, at) => (at === 0 ? [each] : [" ", each]))
        : t("noteAsk.done.nothing", { agent: ask.agent })}
    </span>
  );
}
