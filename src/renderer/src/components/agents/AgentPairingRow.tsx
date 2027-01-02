import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import type {
  AgentActivity,
  AgentClientId,
  AgentDisconnected,
  AgentPairing,
  AgentSetupResult,
  LibraryGroup,
} from "../../../../core/api";
import { writeClipboardText } from "../../clipboard";
import { core } from "../../core";
import { useLanguage, useT } from "../../i18n";
import { useAppStore } from "../../store";
import { buttonStyle, rowFieldClass } from "../ui";
import {
  activityWords,
  doneWords,
  helpUrl,
  pairingInSentence,
  takesParts,
  timeWords,
} from "./agentWords";
import { LaunchDetails } from "./LaunchDetails";
import {
  PairingFoldersButton,
  PairingFoldersFieldset,
  PairingReadsLines,
  usePairingFolders,
} from "./PairingFolders";
import { PairingKeepHereLine, PairingMissingLine, PairingRepairLine } from "./PairingProgramLines";
import { ProposeChoice } from "./ProposeChoice";

/** What setting this agent up just did, shown under it until the page goes. */
export interface JustSetUp {
  pairingId: string;
  result: AgentSetupResult;
  /** True when reopening the bundle rotated an out-of-date key, revoking the old install immediately. */
  rotated?: boolean;
}

/**
 * One connected agent in Settings → AI (#351): its name, what it may read
 * (all of the User's Documents and Notes, or its Folders, #3544) and whether it
 * may propose changes to their notes (#352), both
 * changed in place, when it was last used, its activity (every
 * call, newest first), the details a technical User needs to set it up again,
 * and Disconnect, which stops it at once, as deleting a Connector does. A
 * Skill the User changed, after IncarnaMind's text changed, says so, with a
 * way to replace it that asks first (#3430).
 */
export function AgentPairingRow({
  pairing,
  skillInstalled,
  skillOutOfDate,
  awaitingInstall,
  shimOutOfDate = false,
  isBundleClient = false,
  sealedCheckBlocked,
  broken,
  missing,
  onRepaired,
  folders,
  justSetUp,
  onUndone,
  onInstallReopened,
  onDisconnected,
  hideFolders = false,
}: {
  pairing: AgentPairing;
  /** IncarnaMind's current Skill is in the agent's skills folder. */
  skillInstalled: boolean;
  /** The agent's Skill is one the User changed, and IncarnaMind's text has changed since. */
  skillOutOfDate: boolean;
  /** Its install file waits for the agent, which hasn't connected or been used (#3523). */
  awaitingInstall: boolean;
  /** Its last connection used a legacy v1 shim without mutual verification (ADR-0036). */
  shimOutOfDate?: boolean;
  /** Whether this pairing's agent installs a bundle file that can be reopened to upgrade. */
  isBundleClient?: boolean;
  /** Managed system settings on this computer limit this program to Note conversations only (#4049). */
  sealedCheckBlocked?: "managed-settings";
  /** The program its entry starts has gone since it was connected, so it needs a Repair (#3644). */
  broken: boolean;
  /** The program IncarnaMind starts for it isn't on this computer: where to get it, if known. */
  missing?: string | null;
  /** Its Repair wrote the entry again. */
  onRepaired(): void;
  folders: readonly LibraryGroup[];
  justSetUp: JustSetUp | null;
  onUndone(): void;
  /** The install file was made and opened again; `rotated` is true when an out-of-date key was replaced. */
  onInstallReopened(rotated?: boolean): void;
  /** The agent is disconnected; `agent` is how a sentence names it. */
  onDisconnected(agent: string, left: AgentDisconnected): void;
  /** Shown once in the parent program row when the program is also switched on. */
  hideFolders?: boolean;
}) {
  const t = useT();
  const language = useLanguage();
  const reportError = useAppStore((state) => state.reportError);
  const [open, setOpen] = useState<"folders" | "activity" | null>(null);
  const [activity, setActivity] = useState<AgentActivity[] | null>(null);
  const [copied, setCopied] = useState<"settings" | "skill" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const nameButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);

  // The question takes the focus, on the safe answer, and gives it back when it is closed.
  useEffect(() => {
    if (replacing) keepButton.current?.focus();
    else if (asked.current) replaceButton.current?.focus();
    asked.current = replacing;
  }, [replacing]);

  const closeOnEscape = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Escape") return;
    // Esc closes the question, not Settings.
    event.preventDefault();
    event.stopPropagation();
    setReplacing(false);
  };

  // The activity list follows each call while it is open.
  useEffect(() => {
    if (open !== "activity") return;
    core.listAgentActivity(pairing.id).then(setActivity, reportError);
    return core.on("agents.activity", (call) => {
      if (call.pairingId === pairing.id) setActivity((list) => [call, ...(list ?? [])]);
    });
  }, [open, pairing.id, reportError]);

  const folderState = usePairingFolders(pairing, folders, !hideFolders && open === "folders");
  const copySettings = async (what: "settings" | "skill") => {
    try {
      const setup = await core.copyAgentSetup(pairing.id);
      await writeClipboardText(what === "skill" ? setup.skill : setup.text);
      setCopied(what);
    } catch (error) {
      reportError(error);
    }
  };
  const done = justSetUp?.pairingId === pairing.id ? justSetUp.result : null;
  useEffect(() => {
    if (!done) return;
    const frame = requestAnimationFrame(() => nameButton.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [done]);

  const toggle = (what: "folders" | "activity") => setOpen(open === what ? null : what);

  return (
    <div data-testid="agent-pairing" data-name={pairing.name} className="settings-row">
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-2 pb-1.5">
        <div className="min-w-[min(100%,7rem)] flex-1 text-ui text-ink">
          {renaming ? (
            <RenameAgent pairing={pairing} onDone={() => setRenaming(false)} />
          ) : (
            <button
              type="button"
              data-testid="agent-pairing-name"
              ref={nameButton}
              title={pairing.name}
              onDoubleClick={() => setRenaming(true)}
              onKeyDown={(event) => {
                if (event.key === "F2") {
                  event.preventDefault();
                  setRenaming(true);
                }
              }}
              className="block max-w-full cursor-default truncate text-left"
            >
              {pairing.name}
            </button>
          )}
        </div>
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
          {!hideFolders && (
            <PairingFoldersButton open={open === "folders"} onToggle={() => toggle("folders")} />
          )}
          <button
            type="button"
            data-testid="agent-activity-toggle"
            aria-expanded={open === "activity"}
            onClick={() => toggle("activity")}
            className={buttonStyle("secondary", "sm")}
          >
            {t("agents.pairing.activity")}
          </button>
          <button
            type="button"
            data-testid="agent-disconnect"
            onClick={() =>
              core
                .disconnectAgent(pairing.id)
                .then((left) => onDisconnected(pairingInSentence(pairing, t), left), reportError)
            }
            className={buttonStyle("ghost", "sm")}
          >
            {t("agents.pairing.disconnect")}
          </button>
        </div>
      </div>
      <div className="px-4 pb-3">
        <div
          data-testid="agent-pairing-detail"
          className="mb-2 text-small leading-[18px] text-ink-meta"
        >
          {!hideFolders && (
            <PairingReadsLines
              all={folderState.all}
              leftOut={folderState.leftOut}
              names={folderState.names}
              insideNames={folderState.insideNames}
            />
          )}
          {folderState.propose && (
            <span data-testid="agent-pairing-proposes" className="block">
              {t("agents.pairing.proposes")}
            </span>
          )}
          <span className="block">
            {pairing.lastUsedAt
              ? t("agents.pairing.lastUsed", { when: timeWords(pairing.lastUsedAt, language) })
              : t("agents.pairing.notUsed")}
            {awaitingInstall && (
              <>
                <span aria-hidden="true"> · </span>
                <button
                  type="button"
                  data-testid="agent-install-again"
                  onClick={() =>
                    core
                      .openAgentInstallAgain(pairing.id)
                      .then(() => onInstallReopened(shimOutOfDate), reportError)
                  }
                  className="rounded-sm text-accent underline-offset-2 hover:underline"
                >
                  {t("agents.pairing.installAgain")}
                </button>
              </>
            )}
          </span>
          {skillInstalled && (
            <span data-testid="agent-pairing-skill" className="block">
              {t("agents.pairing.skill", { agent: pairingInSentence(pairing, t) })}
            </span>
          )}
          {pairing.client === "claude-desktop" && folderState.propose && <PairingKeepHereLine />}
          {sealedCheckBlocked === "managed-settings" && (
            <span data-testid="agent-pairing-managed-settings" className="block">
              {t("agents.connect.background.managedSettings", {
                agent: pairingInSentence(pairing, t),
              })}
            </span>
          )}
          {broken && <PairingRepairLine pairing={pairing} onRepaired={onRepaired} />}
          {missing !== undefined && <PairingMissingLine pairing={pairing} installUrl={missing} />}
          {skillOutOfDate && (
            <span data-testid="agent-pairing-skill-old" className="block">
              {replacing ? (
                <>
                  {t("agents.pairing.skillOld.ask")}
                  <span className="block">
                    <button
                      type="button"
                      data-testid="agent-skill-replace-confirm"
                      onKeyDown={closeOnEscape}
                      onClick={() =>
                        core
                          .replaceAgentSkill(pairing.id)
                          .then(() => setReplacing(false), reportError)
                      }
                      className="rounded-sm text-accent underline-offset-2 hover:underline"
                    >
                      {t("agents.pairing.skillOld.confirm")}
                    </button>
                    <span aria-hidden="true"> · </span>
                    <button
                      ref={keepButton}
                      type="button"
                      data-testid="agent-skill-replace-cancel"
                      onKeyDown={closeOnEscape}
                      onClick={() => setReplacing(false)}
                      className="rounded-sm text-accent underline-offset-2 hover:underline"
                    >
                      {t("agents.pairing.skillOld.cancel")}
                    </button>
                  </span>
                </>
              ) : (
                <>
                  {t("agents.pairing.skillOld")}
                  <span aria-hidden="true"> · </span>
                  <button
                    ref={replaceButton}
                    type="button"
                    data-testid="agent-skill-replace"
                    onClick={() => setReplacing(true)}
                    className="rounded-sm text-accent underline-offset-2 hover:underline"
                  >
                    {t("agents.pairing.skillOld.replace")}
                  </button>
                </>
              )}
            </span>
          )}
          {shimOutOfDate && (
            <span data-testid="agent-pairing-shim-old" className="block">
              {isBundleClient ? (
                <>
                  {t("agents.pairing.shimOld.bundle")}
                  {!awaitingInstall && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <button
                        type="button"
                        data-testid="agent-shim-reinstall"
                        onClick={() =>
                          core
                            .openAgentInstallAgain(pairing.id)
                            .then(() => onInstallReopened(true), reportError)
                        }
                        className="rounded-sm text-accent underline-offset-2 hover:underline"
                      >
                        {t("agents.pairing.installAgain")}
                      </button>
                    </>
                  )}
                </>
              ) : (
                t("agents.pairing.shimOld")
              )}
            </span>
          )}
          {done && (
            <p data-testid="agent-setup-done" role="status" className="mt-1">
              {justSetUp?.rotated ? t("agents.done.bundleRotated") : doneWords(done, pairing, t)}
              {done.kind === "wrote" && (
                <>
                  <span aria-hidden="true"> · </span>
                  <button
                    type="button"
                    data-testid="agent-setup-undo"
                    onClick={() => core.undoAgentSetup(pairing.id).then(onUndone, reportError)}
                    className="rounded-sm text-accent underline-offset-2 hover:underline"
                  >
                    {t("agents.done.undo")}
                  </button>
                </>
              )}
              {pairing.client && done.kind === "copy" && (
                <>
                  <span aria-hidden="true"> · </span>
                  <a
                    href={helpUrl(pairing.client as AgentClientId, language)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent underline-offset-2 hover:underline"
                  >
                    {t("agents.settings.help")}
                  </a>
                </>
              )}
            </p>
          )}
        </div>
        {!hideFolders && open === "folders" && (
          <PairingFoldersFieldset pairing={pairing} state={folderState}>
            <div className="mt-2">
              <ProposeChoice
                checked={folderState.propose}
                onChange={folderState.changePropose}
                noFolders={folderState.all}
              />
            </div>
          </PairingFoldersFieldset>
        )}
        {open === "activity" && (
          <ol
            data-testid="agent-activity"
            className="mb-2 flex max-h-64 flex-col gap-1 overflow-y-auto"
          >
            {activity?.length === 0 && (
              <li className="text-small leading-[18px] text-ink-meta">
                {t("agents.activity.empty")}
              </li>
            )}
            {activity?.map((call) => (
              <li
                key={call.id}
                data-testid="agent-activity-call"
                data-outcome={call.outcome}
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-ui leading-5"
              >
                <span className="text-ink-meta">{timeWords(call.at, language)}</span>
                <span className="break-words text-ink-secondary">{activityWords(call, t)}</span>
                {call.request !== null && (
                  <details data-testid="agent-activity-request" className="col-start-2">
                    <summary className="cursor-pointer text-small leading-[18px] text-ink-meta">
                      {t("agents.activity.request")}
                    </summary>
                    <p className="mt-1 text-small leading-[18px] whitespace-pre-wrap break-words text-ink-secondary">
                      {call.request}
                    </p>
                  </details>
                )}
              </li>
            ))}
          </ol>
        )}
        <details>
          <summary className="cursor-pointer text-small leading-[18px] text-ink-meta">
            {t("agents.pairing.details")}
          </summary>
          <button
            type="button"
            data-testid="agent-copy-settings"
            onClick={() => void copySettings("settings")}
            className={`${buttonStyle("ghost", "sm")} mt-1`}
          >
            {copied === "settings" ? t("agents.pairing.copied") : t("agents.pairing.copySettings")}
          </button>
          {takesParts(pairing.client) && <LaunchDetails pairingId={pairing.id} />}
          {!skillInstalled && (
            <>
              <button
                type="button"
                data-testid="agent-copy-skill"
                onClick={() => void copySettings("skill")}
                className={`${buttonStyle("ghost", "sm")} mt-1 ml-2`}
              >
                {copied === "skill" ? t("agents.pairing.copied") : t("agents.pairing.copySkill")}
              </button>
              <p className="mt-1 text-small leading-[18px] text-ink-meta">
                {t("agents.pairing.copySkill.hint")}
              </p>
            </>
          )}
        </details>
      </div>
    </div>
  );
}

/**
 * An agent's name, renamed in place as everywhere (a double-click or F2):
 * Enter or leaving the field saves, Esc cancels, and an empty name changes
 * nothing. Enter while a Chinese input method is composing only composes.
 */
function RenameAgent({ pairing, onDone }: { pairing: AgentPairing; onDone(): void }) {
  const t = useT();
  const reportError = useAppStore((state) => state.reportError);
  const [value, setValue] = useState(pairing.name);
  const field = useRef<HTMLInputElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const finish = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const name = value.trim();
    if (save && name && name !== pairing.name) {
      core.updateAgent(pairing.id, { name }).catch(reportError);
    }
    onDone();
  };

  return (
    <input
      ref={field}
      value={value}
      data-testid="agent-pairing-rename"
      aria-label={t("agents.pairing.renameLabel", { agent: pairingInSentence(pairing, t) })}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter" || event.key === "Escape") {
          // Esc ends the renaming, not Settings.
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === "Enter");
        }
      }}
      onBlur={() => finish(true)}
      className={`${rowFieldClass} w-56 max-w-full`}
    />
  );
}
