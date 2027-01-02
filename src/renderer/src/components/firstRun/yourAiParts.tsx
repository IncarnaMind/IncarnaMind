import { type ReactNode, useEffect, useState } from "react";
import type {
  AgentClient,
  AgentClientId,
  AgentPairing,
  AgentSetupResult,
} from "../../../../core/api";
import { clientInSentence } from "../../../../shared/agentNames";
import { core } from "../../core";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { markOf } from "../agents/AgentMark";
import { clientName } from "../agents/agentWords";
import { LogoDrawing } from "../providers/ProviderLogo";
import { PROVIDER_LOGOS } from "../providers/providerLogos";
import { buttonStyle, checkBoxClass } from "../ui";
import type { StepPlace } from "./SetupPanel";
import { monogram } from "./yourAiList";

/** The pairings that wait for their app's own Install, as Settings › AI is told of them; null until read. */
export function useAwaitingInstall(): readonly string[] | null {
  const [awaiting, setAwaiting] = useState<readonly string[] | null>(null);
  const reportError = useAppStore((state) => state.reportError);
  useEffect(() => {
    core.getAgents().then((settings) => setAwaiting(settings.awaitingInstall), reportError);
    return core.on("agents.changed", (settings) => setAwaiting(settings.awaitingInstall));
  }, [reportError]);
  return awaiting;
}

/** What came of connecting one app in the Your AI step (#3791): its connection, or why it failed. */
export type Done =
  | { client: AgentClient; pairingId: string; result: AgentSetupResult }
  | { client: AgentClient; error: unknown };

/** What the User chose with the apps connected in one press. */
export interface Choice {
  propose: boolean;
}

export { setupLinkClass as linkClass } from "./SetupPanel";

/** The host name shown for an agent's install page (e.g. `opencode.ai`). */
export function installHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export const listClass = "flex flex-col rounded-[10px] shadow-[inset_0_0_0_1px_var(--color-rule)]";

export const rowClass =
  "flex min-h-11 min-w-0 items-center gap-3 border-t border-rule px-3 py-2 first:border-t-0";

export const appChoiceClass =
  "-mx-2 -my-1 flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1 hover:bg-hover";

/** An app's mark in the list: its logo, else its name's first letters. */
export function AppMark({ id, name }: { id: AgentClientId; name: string }) {
  const paths = PROVIDER_LOGOS[markOf(id) ?? ""];
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-chip text-small leading-none text-ink-secondary"
    >
      {paths ? <LogoDrawing paths={paths} className="size-4" /> : monogram(name)}
    </span>
  );
}

/** The step's foot: Back (or `start`), Set up later unless `later` is false, and `main`. */
export function StepFoot({
  place,
  start,
  later,
  main,
}: {
  place: StepPlace;
  start?: ReactNode;
  later?: boolean;
  main?: ReactNode;
}) {
  const t = useT();
  return (
    <>
      {start ??
        (place.back && (
          <button
            type="button"
            data-testid="setup-back"
            onClick={place.back}
            className={`-ml-2.5 ${buttonStyle("ghost", "lg")}`}
          >
            {t("setupPage.back")}
          </button>
        ))}
      <span className="flex-1" />
      {later !== false && (
        <button
          type="button"
          data-testid="setup-skip"
          onClick={place.next}
          className={`${main ? "" : "-mr-2.5 "}${buttonStyle("ghost", "lg")}`}
        >
          {t("providers.setup.later")}
        </button>
      )}
      {main}
    </>
  );
}

/** True only after `waiting` has lasted longer than a moment, so fast reads never flash a line (#4316). */
export function useDelayedWaiting(waiting: boolean, delayMs = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setShown(false);
      return;
    }
    const timer = globalThis.setTimeout(() => setShown(true), delayMs);
    return () => globalThis.clearTimeout(timer);
  }, [waiting, delayMs]);
  return waiting && shown;
}

/** Keeps Connect's horizontal place in the foot when Connect is not offered (#4316). */
export function ConnectSpacer() {
  const t = useT();
  return (
    <span
      aria-hidden="true"
      className={`invisible pointer-events-none select-none ${buttonStyle("primary", "lg")}`}
    >
      {t("setupPage.ai.connect")}
    </span>
  );
}

/**
 * One app found: its tick, or Connected with Undo once it works, or what is still left with Open
 * and Undo while it waits for the User (Install not yet clicked in its own app, #3819); with only
 * the Claude app, what Connect downloads too.
 */
export function FoundRow({
  client,
  pairing,
  waiting,
  ticked,
  installs,
  busy,
  onTick,
  onUndo,
}: {
  client: AgentClient;
  pairing: AgentPairing | null;
  waiting: boolean;
  ticked: boolean;
  installs: boolean;
  /** A press is still connecting: Undo waits for it. */
  busy: boolean;
  onTick(on: boolean): void;
  onUndo(pairing: AgentPairing): void;
}) {
  const t = useT();
  const reportError = useAppStore((state) => state.reportError);
  const name = clientName(client, t);
  const agent = clientInSentence(client, t);
  const canOpenAgain = client.setup === "bundle" || client.setup === "link";
  const words = (
    <>
      <AppMark id={client.id} name={name} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui text-ink" title={name}>
          {name}
        </span>
        {installs && !pairing && (
          <span
            data-testid="setup-app-installs"
            className="text-small leading-[18px] text-ink-meta"
          >
            {t("setupPage.ai.alsoInstalls")}
          </span>
        )}
        {pairing && waiting && (
          <span
            data-testid="setup-app-waiting"
            className="text-small leading-[18px] text-ink-secondary"
          >
            {t(
              canOpenAgain
                ? "setupPage.ai.row.install"
                : client.setup === "command"
                  ? "setupPage.ai.row.command"
                  : "setupPage.ai.row.settings",
              { agent },
            )}
          </span>
        )}
      </span>
    </>
  );
  return (
    <li
      data-testid="setup-app"
      data-value={client.id}
      data-connected={pairing && !waiting ? true : undefined}
      data-waiting={pairing && waiting ? true : undefined}
      className={rowClass}
    >
      {pairing ? (
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {words}
          {waiting ? (
            canOpenAgain && (
              <button
                type="button"
                data-testid="setup-app-open"
                disabled={busy}
                onClick={() => void core.openAgentInstallAgain(pairing.id).catch(reportError)}
                className={buttonStyle("secondary", "sm")}
              >
                {t("setupPage.ai.row.open", { agent })}
              </button>
            )
          ) : (
            <span
              data-testid="setup-app-connected"
              className="shrink-0 text-ui leading-5 text-ink-meta"
            >
              {t("setupPage.ai.connected")}
            </span>
          )}
          <button
            type="button"
            data-testid="setup-app-undo"
            disabled={busy}
            onClick={() => onUndo(pairing)}
            className={buttonStyle("ghost", "sm")}
          >
            {t("agents.done.undo")}
          </button>
        </div>
      ) : (
        <label className={`${appChoiceClass} cursor-pointer has-checked:bg-frame`}>
          {words}
          <input
            type="checkbox"
            data-testid="setup-app-tick"
            aria-label={name}
            checked={ticked}
            onChange={(event) => onTick(event.target.checked)}
            className={`${checkBoxClass} accent-ink`}
          />
        </label>
      )}
    </li>
  );
}
