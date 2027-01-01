import { useRef, useState } from "react";
import appIcon from "../../../../../build/icon/png/128x128.png";
import { FIRST_RUN_STEPS, type FirstRunStep, type WorkKind } from "../../../../core/api";
import { useAgentClients, useAgentPairings } from "../../agentNote";
import { core } from "../../core";
import { useLanguage } from "../../i18n";
import { useAppStore } from "../../store";
import { useTranscriptionServicesRead } from "../../transcriptionServices";
import { preloadWorkspace } from "../../workspaceLoader";
import { ConsentDialog } from "../ConsentDialog";
import { ErrorNotices } from "../ErrorNotices";
import { LinkAddress } from "../LinkAddress";
import { PanelBoundary } from "../PanelBoundary";
import { ChatGptWelcomeDialog } from "../providers/ChatGptSignIn";
import { RequestedDialogs } from "../RequestedDialogs";
import type { StepPlace } from "./SetupPanel";
import { TranscriptionStep } from "./TranscriptionStep";
import { WorkStep } from "./WorkStep";
import { YourAiStep } from "./YourAiStep";
import { connectedAiStepLabel } from "./yourAiList";

const WITHOUT_MEETINGS = FIRST_RUN_STEPS.filter((step) => step !== "meetings");

/**
 * The setup's steps one at a time (#3296). `onEnd` follows the last step's press or skip, with
 * the picks of the first step.
 */
function SetupSteps({
  first,
  onEnd,
}: {
  /** The first step's order, whether this install sent its picks, and any kept progress (#3819). */
  first: {
    workOrder: readonly WorkKind[];
    picksSent: boolean;
    step: FirstRunStep;
    work: readonly WorkKind[];
  };
  onEnd(work: readonly WorkKind[]): void;
}) {
  const [work, setWork] = useState<WorkKind[]>(() => [...first.work]);
  const steps = work.includes("meetings") ? FIRST_RUN_STEPS : WITHOUT_MEETINGS;
  // An earlier install could be on Meetings without having picked it.
  const [at, setAt] = useState(() =>
    Math.min(FIRST_RUN_STEPS.indexOf(first.step), steps.length - 1),
  );
  const workRef = useRef<WorkKind[]>(work);
  workRef.current = work;
  const [sent, setSent] = useState(first.picksSent);
  const [ending, setEnding] = useState(false);
  const language = useLanguage();
  // Read on the first step shown, so Your AI and Meetings have their lists as they open.
  useAgentClients();
  const pairings = useAgentPairings();
  useTranscriptionServicesRead();
  const aiDone = connectedAiStepLabel(pairings, language);
  const persist = (nextAt: number, nextWork: readonly WorkKind[]) => {
    const step = steps[nextAt];
    if (step === "work" || step === "ai" || step === "meetings") {
      core
        .saveFirstRunProgress({ step, work: nextWork })
        .catch((error: unknown) => console.error("Couldn't keep first-run setup progress.", error));
    }
  };
  const updateWork = (nextWork: WorkKind[]) => {
    workRef.current = nextWork;
    setWork(nextWork);
    persist(at, nextWork);
  };
  const place: StepPlace = {
    steps,
    at,
    ...(aiDone !== null && { done: { ai: aiDone } }),
    next: () => {
      if (at + 1 < steps.length) {
        const nextAt = at + 1;
        setAt(nextAt);
        persist(nextAt, workRef.current);
        return;
      }
      if (ending) return;
      setEnding(true);
      onEnd(workRef.current);
    },
    ...(at > 0 && {
      back: () => {
        const prevAt = at - 1;
        setAt(prevAt);
        persist(prevAt, workRef.current);
      },
    }),
  };
  const step = steps[at];
  if (step === "work") {
    return (
      <WorkStep
        place={place}
        order={first.workOrder}
        work={work}
        onWork={updateWork}
        sent={sent}
        onSent={() => setSent(true)}
      />
    );
  }
  if (step === "ai") return <YourAiStep place={place} />;
  return <TranscriptionStep place={place} />;
}

/**
 * The first run's setup (#3296), the window's only page while it shows: what the User works on,
 * then their AI and, for Meetings, transcription, one short step each, every one skippable.
 * The dialogs a step can raise (a consent, a local model's download, a problem) draw over it as
 * they do over the app.
 */
export function SetupPage({
  workOrder,
  picksSent,
  initialStep,
  initialWork,
}: {
  workOrder: WorkKind[];
  picksSent: boolean;
  initialStep: FirstRunStep;
  initialWork: WorkKind[];
}) {
  const finishSetup = useAppStore((state) => state.finishSetup);
  return (
    <div
      data-testid="first-run-setup"
      className="relative flex h-screen flex-col overflow-hidden bg-frame"
    >
      {/* The window's top moves it, as the app's band does. */}
      <div aria-hidden="true" className="title-bar absolute inset-x-0 top-0 h-11" />
      <main className="flex min-h-0 flex-1 flex-col items-center gap-6 px-4 pt-[clamp(3rem,9vh,6.5rem)] pb-10 [@media(max-height:620px)]:gap-2 [@media(max-height:620px)]:pt-11 [@media(max-height:620px)]:pb-2.5">
        <p className="flex shrink-0 items-center gap-2.5 text-ui leading-6 text-ink">
          <img src={appIcon} alt="" className="size-9 [@media(max-height:620px)]:size-7" />
          IncarnaMind
        </p>
        <SetupSteps
          first={{ workOrder, picksSent, step: initialStep, work: initialWork }}
          onEnd={(work) => {
            void preloadWorkspace()
              .catch(() => undefined)
              .then(() => finishSetup(work));
          }}
        />
      </main>
      <PanelBoundary name="overlays">
        <RequestedDialogs />
        <ChatGptWelcomeDialog />
        <ConsentDialog />
      </PanelBoundary>
      <ErrorNotices />
      <LinkAddress />
    </div>
  );
}
