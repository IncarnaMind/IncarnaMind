import { useEffect, useLayoutEffect, useRef } from "react";
import { useConnectedAgentsRead, useReadAgentsToAsk } from "../../askYourAi";
import { useExports } from "../../exports";
import { useHomeView, useMindNoteStates, useOwnMinds } from "../../home";
import { latestAddedIds, useJustAdded } from "../../justAdded";
import { useMinuteClock } from "../../minuteClock";
import { usePasteStartsNote } from "../../pasteStartsNote";
import { rowsIn, useSelectionOrder } from "../../selection";
import { allExamples, isOwnDocument, useAppStore } from "../../store";
import { useHomeNextStep } from "../../useHomeNextStep";
import { ActionProblemLine } from "../ActionProblemLine";
import { CallOffersTip } from "./CallOffersTip";
import { ComingUp } from "./ComingUp";
import { HomeAsk, HomeFootConnect } from "./HomeAsk";
import { HomeHeader } from "./HomeHeader";
import { HomeJustAdded } from "./HomeJustAdded";
import { HomeNextStep } from "./HomeNextStep";
import { MeetingOfferLine } from "./MeetingOfferLine";
import { RecentMinds } from "./RecentMinds";

export function HomePane() {
  const now = useMinuteClock();
  const minds = useOwnMinds();
  const notes = useMindNoteStates(minds);
  const exported = useAppStore((state) => state.settings?.device.gettingStarted.exported ?? false);
  const result = useExports((state) => state.result);
  const saved =
    result?.state === "saved" &&
    result.format === "docx" &&
    minds.some((mind) => mind.id === result.mindId)
      ? { mindId: result.mindId, path: result.path, at: result.at }
      : null;
  const hasDocuments = useAppStore((state) =>
    state.documents.some((document) => isOwnDocument(document, allExamples(state))),
  );
  const { ids: addedIds, adds: addedBatches } = useJustAdded();
  const latestAdded = latestAddedIds(addedIds, addedBatches);
  const addedCount = useAppStore((state) =>
    latestAdded.size === 0
      ? 0
      : state.documents.reduce(
          (total, document) => total + (latestAdded.has(document.id) ? 1 : 0),
          0,
        ),
  );
  const next = useHomeNextStep(minds, notes, exported, saved);
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(null);
  // Nothing of their own yet: Home's buttons and input take the lead (#3767).
  const starting = !exported && minds.length === 0 && !next && addedCount === 0;
  const empty = starting && !hasDocuments;
  const scroller = useRef<HTMLDivElement>(null);
  usePasteStartsNote(scroller);
  const focusedOnOpen = useRef(false);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = useHomeView.getState().scrollTop;
  }, []);
  useEffect(() => {
    if (focusedOnOpen.current || agents === null) return;
    focusedOnOpen.current = true;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active !== document.documentElement) return;
    const target = scroller.current?.querySelector<HTMLElement>(
      '[data-testid="home-ask-input"], [data-testid="home-add-files"]',
    );
    if (!target || !scroller.current) return;
    const scrollerBox = scroller.current.getBoundingClientRect();
    const targetBox = target.getBoundingClientRect();
    const inView =
      scrollerBox.height === 0 ||
      (targetBox.top >= scrollerBox.top && targetBox.bottom <= scrollerBox.bottom);
    target.focus({ preventScroll: inView });
  }, [agents]);
  // ⌘A takes the Recent list.
  useSelectionOrder("home", () => rowsIn(scroller.current));
  return (
    <section
      data-testid="home"
      data-surface="home"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-sheet text-ui text-ink"
    >
      <div
        ref={scroller}
        data-testid="home-scroller"
        onScroll={(event) => useHomeView.setState({ scrollTop: event.currentTarget.scrollTop })}
        className="@container/home min-h-0 flex-1 overflow-y-auto"
      >
        <div
          className={`mx-auto w-full max-w-[760px] px-6 pb-24 @max-[760px]/home:px-4 ${empty ? "pt-[clamp(2rem,30vh-8rem,16rem)]" : "pt-10 @max-[760px]/home:pt-8"}`}
        >
          <HomeHeader now={now} welcome={minds.length === 0 && !hasDocuments} />
          <HomeAsk starting={starting} empty={empty} />
          {addedCount > 0 ? (
            <HomeJustAdded
              ids={addedIds}
              shownIds={latestAdded}
              adds={addedBatches}
              count={addedCount}
            />
          ) : (
            next && (
              <div className="mb-6">
                <HomeNextStep step={next} />
              </div>
            )
          )}
          <MeetingOfferLine />
          <CallOffersTip />
          <ComingUp now={now} />
          <ActionProblemLine place="home" className="mb-4" />
          <RecentMinds now={now} states={notes} />
        </div>
      </div>
      {!starting && <HomeFootConnect />}
    </section>
  );
}
