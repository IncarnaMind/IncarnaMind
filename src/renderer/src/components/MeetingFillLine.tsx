import { Editor } from "@tiptap/core";
import { useRef } from "react";
import {
  BLOCK_ID_ATTRIBUTE,
  type Meeting,
  type MeetingFillProblem,
  type ProviderErrorKind,
} from "../../../core/api";
import type { MessageKey } from "../../../shared/i18n";
import { isPartialMeetingFill } from "../../../shared/meetingFill";
import { useNoModel } from "../askYourAi";
import { core } from "../core";
import { serviceSaidText } from "../errors";
import { fixAction } from "../fixAction";
import { useT } from "../i18n";
import { billingUrlOfProvider } from "../keyRefusals";
import { useFillStep } from "../meetingFillSteps";
import { useNotesAgentId, useNotesAsked } from "../meetingNotesAsked";
import { useMeetings } from "../meetings";
import { clockTime } from "../meetingTime";
import { showMeetingNoteView } from "../meetingViews";
import { useModelNames, useServiceName } from "../modelNames";
import { useNoAiForNote, useNoteReadSinceStop } from "../ownAiPanel";
import { answerProblem } from "../problems";
import { useProviderById } from "../providerLookup";
import { speechModelDownload } from "../speechModelDownload";
import { useAppStore } from "../store";
import { CheckLineIcon } from "./icons";
import { MeetingAgentNotes } from "./meetings/MeetingAgentNotes";
import { type ProblemAction, ProblemLine } from "./ProblemLine";
import { useTabPlace } from "./tabs/tabItems";

const REASONS = {
  model: "meetings.fill.problem.model",
  empty: "meetings.fill.problem.empty",
  unchecked: "meetings.fill.problem.unchecked",
  stopped: "meetings.fill.problem.stopped",
  "user-stopped": "meetings.fill.problem.userStopped",
  "local-mode": "meetings.fill.problem.localMode",
  "not-allowed": "meetings.fill.problem.notAllowed",
  "no-model": "meetings.fill.problem.noModel",
  "model-removed": "meetings.fill.problem.modelRemoved",
  "no-transcript": "meetings.fill.problem.noTranscript",
  added: "memos.fill.problem.added",
} as const satisfies Record<MeetingFillProblem["kind"], MessageKey>;

/** A provider's errors the User can act on: the line says them as a failed Answer does (#3099). */
const PROVIDER_REASONS: ReadonlySet<ProviderErrorKind> = new Set([
  "auth",
  "out-of-credit",
  "rate-limit",
  "network",
]);

/**
 * For `PROVIDER_REASONS`, a failed request as a failed Answer gives it: its sentence, and the action
 * that fixes it where there is one; else null.
 */
function useProviderProblem(
  problem: MeetingFillProblem | null | undefined,
): { line: string; fix: ProblemAction | undefined } | null {
  const t = useT();
  const providerId = problem?.model?.providerId ?? null;
  const service = useServiceName(providerId);
  const names = useModelNames();
  const provider = useProviderById(providerId);
  if (problem?.kind !== "model" || !problem.error || !PROVIDER_REASONS.has(problem.error)) {
    return null;
  }
  const billingUrl = billingUrlOfProvider(provider);
  const modelId = problem.model?.modelId ?? null;
  const { line, fix } = answerProblem(problem.error, provider?.kind, undefined, {
    ...(billingUrl && { billingUrl }),
    ...(provider && { local: provider.service === null }),
  });
  const action = fixAction(
    fix,
    {
      kind: problem.error,
      providerId,
      modelId,
      failedAt: null,
      onOpenSettings: (page, at) => useAppStore.getState().openSettings(page, at),
    },
    t,
  );
  return {
    line: t(line, {
      service,
      model: modelId ? names(modelId, providerId).name : t("answer.error.thisModel"),
    }),
    fix: action && { ...action, testId: "meeting-fill-fix" },
  };
}

/** A voice memo's note is written, not filled in (#1568): its own words where they differ. */
const WORDS = {
  meeting: {
    waiting: "meetings.fill.waiting",
    filling: "meetings.fill.filling",
    fillingLocal: "meetings.fill.fillingLocal",
    filled: "meetings.fill.filled",
    undone: "meetings.fill.undone",
    again: "meetings.fill.again",
    failed: "meetings.fill.failed",
    failedProvider: "meetings.fill.failed.provider",
  },
  memo: {
    waiting: "memos.fill.waiting",
    filling: "memos.fill.filling",
    fillingLocal: "memos.fill.fillingLocal",
    filled: "memos.fill.filled",
    undone: "memos.fill.undone",
    again: "memos.fill.again",
    failed: "memos.fill.failed",
    failedProvider: "memos.fill.failed.provider",
  },
} as const satisfies Record<Meeting["kind"], Record<string, MessageKey>>;

/**
 * Where filling the notes in from the Transcript is (#142), one line under a stopped Meeting:
 * finishing the Transcript, filling in (on this computer, where it is), "Notes filled in ·
 * Undo", or why they weren't, with Try again. A voice memo's says its note was written, or that
 * its Transcript went in as it is, and why. `editor`: the one it shows in, whose own Undo may
 * hold the fill. What the User asked of it and couldn't be done says so in its place.
 */
function editorHasAddedBlock(
  editor: object | undefined,
  ids: readonly string[] | undefined,
): boolean {
  if (!ids?.length || !(editor instanceof Editor) || editor.isDestroyed) return false;
  const wanted = new Set(ids);
  let found = false;
  editor.state.doc.descendants((node) => {
    if (found) return false;
    if (node.isBlock && wanted.has(node.attrs[BLOCK_ID_ATTRIBUTE])) {
      found = true;
      return false;
    }
    return node.isBlock;
  });
  return found;
}

export function MeetingFillLine({ meeting, editor }: { meeting: Meeting; editor?: object }) {
  const t = useT();
  const names = useModelNames();
  const place = useTabPlace();
  const step = useFillStep(meeting.id, editor);
  const problem = useMeetings((state) => state.problems[meeting.id]);
  const provider = useProviderProblem(meeting.fill?.problem);
  const noModel = useNoModel();
  const noAi = useNoAiForNote(meeting.mindId) && noModel;
  const readNow = useNoteReadSinceStop(meeting);
  const memoNotesAsked = useNotesAsked(
    meeting,
    meeting.kind === "memo" && meeting.fill?.state === "own-ai",
  );
  const notesAgentId = useNotesAgentId(meeting);
  // Keep showing the filling line if `meetings.changed` ("filled") arrives a frame before the Yjs
  // update registers the Undo step, so the slot never collapses and pushes the new blocks (#5269).
  const wasFilling = useRef(false);
  const rawState = meeting.fill?.state;
  const awaitingBlocks =
    meeting.kind === "meeting" &&
    rawState === "filled" &&
    wasFilling.current &&
    step === null &&
    (meeting.fill?.addedBlockIds?.length ?? 0) > 0 &&
    !editorHasAddedBlock(editor, meeting.fill?.addedBlockIds);
  if (rawState === "waiting" || rawState === "filling") {
    wasFilling.current = true;
  } else if (!awaitingBlocks) {
    wasFilling.current = false;
  }
  if (!meeting.fill) return null;
  // The editor holding the fill on its own Undo is ahead of the core, which follows it.
  const fill = awaitingBlocks
    ? { ...meeting.fill, state: "filling" as const }
    : step === "undone" && meeting.fill.state === "filled"
      ? { ...meeting.fill, state: "undone" as const }
      : step === "top" && meeting.fill.state === "undone"
        ? { ...meeting.fill, state: "filled" as const }
        : meeting.fill;
  // Write notes at the Note's foot asks the User's own AI there (#3762).
  if (fill.state === "own-ai" && notesAgentId) {
    if (meeting.kind === "meeting" || memoNotesAsked !== false) return null;
    return <MeetingAgentNotes meeting={meeting} agentId={notesAgentId} />;
  }
  if (readNow) return null;
  const words = WORDS[meeting.kind];
  const again = (label: string): ProblemAction => ({
    label,
    testId: "meeting-fill-again",
    onClick: () => void useMeetings.getState().fillNotes(meeting.id),
  });
  const undo: ProblemAction = {
    label: t("meetings.fill.undo"),
    testId: "meeting-fill-undo",
    onClick: () => void useMeetings.getState().undoFill(meeting.id, editor),
  };
  const allow: ProblemAction | undefined =
    fill.problem?.kind === "not-allowed" && fill.problem.serviceId && fill.problem.flow
      ? {
          label: t("privacy.flows.allow"),
          testId: "meeting-fill-allow",
          onClick: () => {
            const flow = fill.problem?.flow;
            const serviceId = fill.problem?.serviceId;
            if (!flow || !serviceId) return;
            void core
              .allowDataFlow(flow, serviceId)
              .then(() => useMeetings.getState().fillNotes(meeting.id))
              .catch((error: unknown) => useAppStore.getState().reportError(error));
          },
        }
      : undefined;
  const connectAi: ProblemAction | undefined =
    fill.problem?.kind === "no-model" && noAi
      ? {
          label: t(
            fill.problem.agent ? "meetings.notesAgent.settings" : "agents.install.connectYourAi",
          ),
          testId: "meeting-fill-connect",
          onClick: () => useAppStore.getState().openSettings("ai"),
        }
      : undefined;
  // Said in the interface's words now; a model's own words show on hover.
  const reasonOf = (problem: MeetingFillProblem | null) =>
    t(
      meeting.kind === "memo" && problem?.kind === "not-allowed"
        ? "memos.fill.problem.notAllowed"
        : problem?.kind === "no-model" && problem.agent
          ? "meetings.fill.problem.agentUnreached"
          : REASONS[problem?.kind ?? "model"],
      {
        service: problem?.service ?? "",
        agent: problem?.agent ?? "",
        model: problem?.model ? names(problem.model.modelId, problem.model.providerId).name : "",
      },
    );

  // A provider's sentence is one of its own, so it gets a frame of its own (#3099).
  const notFilled = (problem: MeetingFillProblem | null) =>
    provider && problem?.kind === "model"
      ? t(words.failedProvider, { problem: provider.line })
      : t(words.failed, { reason: reasonOf(problem) });

  const transcript = meeting.transcript;
  // A call's notes go in while its speakers may still be told apart (#2839): the line says so
  // until the pass ends, as their Citations may then name who spoke.
  const separating =
    meeting.kind === "meeting" && transcript?.state === "saved" && transcript.separating;
  const telling = separating ? [t("meetings.transcript.separating")] : [];

  if (problem && fill.state !== "waiting" && fill.state !== "filling") {
    return (
      <ProblemLine
        testId="meeting-fill-line"
        role="alert"
        action={
          fill.state === "filled"
            ? undo
            : again(t(fill.state === "undone" ? words.again : "meetings.fill.tryAgain"))
        }
      >
        {problem(t)}
      </ProblemLine>
    );
  }
  if (fill.state === "waiting" || fill.state === "filling") {
    // From Stop, a Meeting's note says what is under way, each step only while it runs: its
    // Transcript's last lines, its speakers told apart, the note, then its claims' checks
    // (#2839). A Transcript that stopped says why in its own line.
    const waiting = meeting.kind === "meeting" && fill.state === "waiting" && !transcript?.problem;
    const finishing = waiting && transcript?.state !== "saved";
    const downloading = finishing ? speechModelDownload(transcript?.model ?? null, t) : null;
    const checking = fill.state === "filling" ? (fill.checking ?? 0) : 0;
    const part = fill.state === "filling" && meeting.kind === "meeting" ? fill.part : undefined;
    const text = downloading
      ? t("meetings.transcript.finishingDownload", downloading)
      : finishing
        ? t("meetings.transcript.finishing")
        : waiting && separating
          ? t("meetings.transcript.separating")
          : fill.state === "waiting" && !waiting
            ? t(words.waiting)
            : checking > 0
              ? t(
                  fill.local
                    ? checking === 1
                      ? "meetings.fill.checkingLocal.one"
                      : "meetings.fill.checkingLocal"
                    : checking === 1
                      ? "meetings.fill.checking.one"
                      : "meetings.fill.checking",
                  { count: checking },
                )
              : part
                ? t(fill.local ? "meetings.fill.fillingPartLocal" : "meetings.fill.fillingPart", {
                    part: part.at,
                    total: part.of,
                  })
                : t(fill.local ? words.fillingLocal : words.filling);
    return (
      <ProblemLine
        testId="meeting-fill-line"
        role="status"
        details={fill.state === "filling" ? telling : []}
        action={
          meeting.kind === "meeting" && fill.state === "filling"
            ? {
                label: t("meetings.fill.stop"),
                testId: "meeting-fill-stop",
                onClick: () => void useMeetings.getState().stopNotes(meeting.id),
              }
            : undefined
        }
      >
        <span className={fill.state === "filling" || waiting ? "answer-writing" : undefined}>
          {text}
        </span>
      </ProblemLine>
    );
  }
  const serviceSaid =
    fill.problem?.kind === "model" && (!fill.problem.error || fill.problem.error === "unknown")
      ? serviceSaidText(fill.problem.message, t)
      : undefined;
  const omitted = fill.omitted ?? 0;
  const unfinishedParts = fill.unfinishedParts ?? 0;
  const stretches = fill.stretches ?? [];
  if (
    meeting.kind === "meeting" &&
    ((fill.state === "filled" && isPartialMeetingFill(fill)) ||
      (fill.state === "failed" && (omitted > 0 || unfinishedParts > 0 || stretches.length > 0)))
  ) {
    const filled = fill.state === "filled";
    const documentId = meeting.transcript?.documentId;
    // That reason already says every item was left out.
    const counted = filled || fill.problem?.kind !== "unchecked";
    return (
      <ProblemLine
        testId="meeting-fill-line"
        role={filled ? "status" : "alert"}
        serviceSaid={filled ? undefined : serviceSaid}
        details={[
          ...(filled ? telling : []),
          ...(omitted > 0 && counted
            ? [
                t(omitted === 1 ? "meetings.fill.omitted.one" : "meetings.fill.omitted", {
                  count: omitted,
                }),
              ]
            : []),
          ...stretches.map(({ from, to, notes }) =>
            t(notes === "none" ? "meetings.fill.stretch.none" : "meetings.fill.stretch.thin", {
              from: clockTime(from),
              to: clockTime(to),
            }),
          ),
          // The stretches say which parts, with their times: the count is for a fill without them.
          ...(unfinishedParts > 0 && !stretches.some(({ notes }) => notes === "none")
            ? [
                t(
                  unfinishedParts === 1
                    ? "meetings.fill.unfinishedParts.one"
                    : "meetings.fill.unfinishedParts",
                  { count: unfinishedParts },
                ),
              ]
            : []),
        ]}
        action={
          // A refused key, missing permission, missing AI, or exhausted credit is mended there, not in the Transcript.
          !filled && (allow ?? connectAi ?? provider?.fix)
            ? (allow ?? connectAi ?? provider?.fix)
            : documentId && place
              ? {
                  label: t("meetings.fill.viewTranscript"),
                  testId: "meeting-fill-transcript",
                  onClick: () =>
                    showMeetingNoteView(place.tabId, meeting.mindId, "transcript", {
                      focus: true,
                    }),
                }
              : undefined
        }
        also={filled ? undo : allow || connectAi ? undefined : again(t("meetings.fill.tryAgain"))}
      >
        {filled ? t("meetings.fill.partial") : notFilled(fill.problem)}
      </ProblemLine>
    );
  }
  if (fill.state === "filled") {
    // A call's note fills in as any AI edit applies: its line goes once the User types (#2527). A tab
    // switch is no typing: the tab's next editor finds the step, its line with it (#3099, #3115).
    if (meeting.kind === "meeting" && step !== "top") return null;
    return (
      <ProblemLine
        testId="meeting-fill-line"
        role="status"
        details={telling}
        action={undo}
        also={fill.mode === "transcript" ? allow : undefined}
      >
        {fill.mode === "transcript" ? (
          t("memos.fill.asIs", { reason: reasonOf(fill.problem) })
        ) : (
          <>
            {meeting.kind === "meeting" && <CheckLineIcon className="mr-1 inline align-[-2px]" />}
            {t(words.filled)}
          </>
        )}
      </ProblemLine>
    );
  }
  if (fill.state === "undone") {
    return (
      <ProblemLine testId="meeting-fill-line" role="status" action={again(t(words.again))}>
        {t(words.undone)}
      </ProblemLine>
    );
  }
  const stoppedByUser = fill.problem?.kind === "user-stopped";
  return (
    <ProblemLine
      testId="meeting-fill-line"
      role={stoppedByUser ? "status" : "alert"}
      serviceSaid={serviceSaid}
      action={allow ?? connectAi ?? provider?.fix ?? again(t("meetings.fill.tryAgain"))}
      also={allow || connectAi ? undefined : provider?.fix && again(t("meetings.fill.tryAgain"))}
    >
      {stoppedByUser ? reasonOf(fill.problem) : notFilled(fill.problem)}
    </ProblemLine>
  );
}
