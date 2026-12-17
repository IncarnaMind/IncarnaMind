import type { GettingStarted } from "../../core/api";
import type { UpdateOffer } from "../../shared/bridge";
import type { AppState } from "./store";

export const stepsShownOf = (progress: GettingStarted | undefined): boolean =>
  progress?.started === true && !progress.hidden;

export const firstOpenOf = (progress: GettingStarted | undefined): boolean =>
  stepsShownOf(progress) &&
  !(progress?.indexed && (progress?.askedOwn || progress?.askedReady) && progress?.citationChecked);

/** The first open's steps are shown and step 3 is in hand: a Citation is the next thing to check. */
export const citationStepOpen = (progress: GettingStarted | undefined): boolean =>
  stepsShownOf(progress) &&
  progress?.indexed === true &&
  (progress.askedOwn || progress.askedReady) &&
  !progress.citationChecked;

export type NudgeId = "usage-data" | "update";

type NudgeState = Pick<
  AppState,
  "settings" | "privacy" | "ownAnswerArrived" | "askedOwnAtLaunch" | "usageNotice"
>;

// A newcomer meets one ask at a time: a release asks once the first own Answer has arrived and the
// steps are done or closed, or at the next launch if they are still open.
export function usageDataShown(state: NudgeState): boolean {
  const usageData = state.privacy?.usageData;
  if (!usageData?.available || usageData.localMode || state.usageNotice === "answered")
    return false;
  if (usageData.testerBuild) return !usageData.asked || state.usageNotice === "kept";
  if (usageData.asked) return false;
  const stepsOver = !firstOpenOf(state.settings?.device.gettingStarted);
  return state.askedOwnAtLaunch || (state.ownAnswerArrived && stepsOver);
}

/** A new version (#1042), unless the User closed its card, after the first open's steps. */
export const updateShown = (state: NudgeState, update: UpdateOffer | null): boolean =>
  update !== null &&
  state.settings !== null &&
  state.settings.device.updateDismissed !== update.version &&
  !firstOpenOf(state.settings.device.gettingStarted);

const ORDER: readonly {
  id: NudgeId;
  shown(state: NudgeState, update: UpdateOffer | null): boolean;
}[] = [
  { id: "usage-data", shown: usageDataShown },
  { id: "update", shown: updateShown },
];

export const chooseNudge = (state: NudgeState, update: UpdateOffer | null = null): NudgeId | null =>
  ORDER.find((nudge) => nudge.shown(state, update))?.id ?? null;
