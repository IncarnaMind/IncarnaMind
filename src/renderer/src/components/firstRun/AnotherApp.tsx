import type { AgentClient } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { appToGet, GetTheApp } from "../agents/AppNotHere";
import { clientName } from "../agents/agentWords";
import {
  type AgentChoice,
  ConnectAgentFields,
  useAgentConnection,
} from "../agents/ConnectAgentFields";
import { ChevronRightLineIcon } from "../icons";
import { SLOT, Slotted } from "../Slotted";
import { buttonStyle } from "../ui";
import { SetupPanel, type StepPlace } from "./SetupPanel";
import { anotherApps } from "./yourAiList";
import { AppMark, type Choice, type Done, installHost, linkClass, StepFoot } from "./yourAiParts";

const notHereClass = "rounded-lg bg-frame px-3 py-2.5 text-ui leading-5 text-ink-secondary";

/**
 * Another app… in the Your AI step (#3791): the AI apps that aren't on this computer and Other
 * agent, each connected through the sheet Settings › AI connects it with.
 */
export function AnotherApp({
  place,
  clients,
  chosen,
  onChoose,
  onBack,
  onDone,
}: {
  place: StepPlace;
  clients: readonly AgentClient[];
  chosen: AgentClient | null;
  onChoose(client: AgentClient): void;
  onBack(): void;
  onDone(done: Done, choice: Choice): void;
}) {
  const t = useT();
  const language = useLanguage();
  const connection = useAgentConnection();
  const crumb = {
    label: chosen ? t("setupPage.ai.another.title") : t("setupPage.ai.title"),
    onClick: onBack,
  };
  if (chosen) {
    const getApp = appToGet(chosen);
    const connect = async (choice: AgentChoice) => {
      const done = await connection.connect(chosen, choice, { enable: true });
      if (!done) return;
      onDone(
        { client: chosen, pairingId: done.pairingId, result: done.result },
        { propose: choice.propose },
      );
    };
    return (
      <SetupPanel
        place={place}
        view={`app:${chosen.id}`}
        title={clientName(chosen, t)}
        crumb={crumb}
        foot={null}
      >
        <div data-testid="setup-another-connect" className="flex flex-col gap-3 pb-4">
          {getApp && (
            <p data-testid="setup-not-installed" className={notHereClass}>
              {t("error.agent.notInstalled", { agent: clientName(chosen, t) })}
            </p>
          )}
          {!getApp && !chosen.installed && chosen.noteConversation && chosen.installUrl && (
            <p data-testid="setup-not-installed" className={notHereClass}>
              <Slotted
                message={t("setupPage.ai.notInstalled", {
                  agent: clientName(chosen, t),
                  site: SLOT,
                })}
                slot={
                  <a
                    href={chosen.installUrl}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="setup-not-installed-link"
                    className={linkClass}
                  >
                    {installHost(chosen.installUrl)}
                  </a>
                }
              />
            </p>
          )}
          <ConnectAgentFields
            client={chosen}
            problem={connection.problem}
            actions={({ choice, disabled }) => (
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="setup-skip"
                  onClick={place.next}
                  className={buttonStyle("ghost", "md")}
                >
                  {t("providers.setup.later")}
                </button>
                {getApp ? (
                  <GetTheApp
                    url={getApp}
                    size="md"
                    disabled={disabled || connection.busy}
                    testId="setup-another-allow"
                    onConnect={() => void connect(choice)}
                  />
                ) : (
                  <button
                    type="button"
                    data-testid="setup-another-allow"
                    disabled={disabled || connection.busy}
                    onClick={() => void connect(choice)}
                    className={buttonStyle("primary", "md")}
                  >
                    {t("setupPage.ai.connect")}
                  </button>
                )}
              </div>
            )}
          />
        </div>
      </SetupPanel>
    );
  }
  return (
    <SetupPanel
      place={place}
      view="another"
      title={t("setupPage.ai.another.title")}
      crumb={crumb}
      foot={<StepFoot place={place} start={<span />} />}
    >
      <ul data-testid="setup-another" className="grid grid-cols-2 gap-2 max-[520px]:grid-cols-1">
        {anotherApps(clients, language).map((client) => {
          const name = clientName(client, t);
          return (
            <li key={client.id} className="flex min-w-0">
              <button
                type="button"
                data-testid="setup-another-app"
                data-value={client.id}
                onClick={() => onChoose(client)}
                className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg px-3 py-2 text-left text-ui text-ink shadow-[inset_0_0_0_1px_var(--color-rule-strong)] hover:bg-hover"
              >
                <AppMark id={client.id} name={name} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                  {client.installsByCommand && !client.installed && (
                    <span
                      data-testid="setup-another-command"
                      className="truncate text-small leading-[18px] text-ink-meta"
                    >
                      {t("setupPage.ai.another.command")}
                    </span>
                  )}
                </span>
                <ChevronRightLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
              </button>
            </li>
          );
        })}
      </ul>
    </SetupPanel>
  );
}
