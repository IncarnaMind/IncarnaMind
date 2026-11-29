import { useT } from "../../i18n";
import {
  FirstTranscriptionChoiceFields,
  useFirstTranscriptionChoice,
} from "../meetings/FirstTranscriptionChoice";
import { buttonStyle } from "../ui";
import { SetupPanel, type StepPlace } from "./SetupPanel";

/**
 * The setup's last step (#3296, #3893): where meeting audio is turned into text, as
 * `useFirstTranscriptionChoice` says. While the cloud service's key box is empty, one main button
 * ("Set up when I record") leaves the choice to the first recording so a User with no key isn't
 * shown two buttons that do the same (#3536, #3893). Once a key is typed, one is already added, or
 * this computer is chosen, Finish keeps the choice beside a quiet "Set up when I record". Until
 * the services are read it waits: a key already added may be the one to use.
 */
export function TranscriptionStep({ place }: { place: StepPlace }) {
  const t = useT();
  const setup = useFirstTranscriptionChoice();
  const laterOnly =
    setup.shown === "cloud" &&
    (setup.read.state !== "ready" || (!setup.working && setup.step.key.text === ""));
  const next = async () => {
    if (laterOnly) return place.next();
    if (!setup.ready) return;
    if (await setup.finish()) place.next();
  };

  return (
    <SetupPanel
      place={place}
      view="meetings"
      title={t("setupPage.meetings.title")}
      lead={t("setupPage.meetings.lead")}
      foot={
        <>
          {place.back && (
            <button
              type="button"
              data-testid="setup-back"
              onClick={place.back}
              className={`-ml-2.5 ${buttonStyle("ghost", "lg")}`}
            >
              {t("setupPage.back")}
            </button>
          )}
          <span className="flex-1" />
          {!laterOnly && (
            <button
              type="button"
              data-testid="setup-skip"
              onClick={place.next}
              disabled={setup.busy}
              className={buttonStyle("ghost", "lg")}
            >
              {t("setupPage.meetings.later")}
            </button>
          )}
          <button
            type="button"
            data-testid="setup-next"
            disabled={setup.busy || (laterOnly ? setup.read.state === "loading" : !setup.ready)}
            onClick={() => void next()}
            className={buttonStyle("primary", "lg")}
          >
            {t(laterOnly ? "setupPage.meetings.later" : "setupPage.finish")}
          </button>
        </>
      }
    >
      <FirstTranscriptionChoiceFields setup={setup} onEnter={() => void next()} />
    </SetupPanel>
  );
}
