import { useEffect, useState } from "react";
import { type AgentClientId, NOTE_MODES, type NoteMode } from "../../../../core/api";
import type { MessageKey } from "../../../../shared/i18n";
import { core } from "../../core";
import { useT } from "../../i18n";
import { useBackgroundAgent, useNoteAsks } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { CheckLineIcon, ChevronRightLineIcon } from "../icons";
import { menuClass, menuTitleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { pairingRunnerName } from "./turnAgent";

/** The modes Claude Code names, each with its own word on the pill. */
const NAMED = new Set(["default", "auto", "plan", "acceptEdits", "bypassPermissions", "dontAsk"]);
const REFUSED = new Set([
  "auto_mode_settings",
  "auto_mode_model",
  "auto_mode_unavailable",
  "auto_mode_circuit_breaker",
  "auto_mode_fast_mode",
]);

/**
 * Whether the User's own AI asks before it acts or works on its own, by the input after the model
 * (#3765, #3731). It starts on the User's own settings for the AI and names the mode they say,
 * whichever it is; a choice holds for this conversation only (following across Notes) and writes
 * nothing into the AI's own settings, and while a request runs the AI takes it from its next step.
 * Nothing until a request has named the AI's mode; after a restart, Your setting until one names it
 * again, as the mode it named before may have changed since (#4392).
 */
export function NoteModeChoice({
  mindId,
  conversationId,
}: {
  mindId: string;
  conversationId: string | null;
}) {
  const t = useT();
  const activePairing = useBackgroundAgent(mindId);
  const activePairingId = activePairing?.id ?? null;
  const agent =
    useNoteAsks((state) =>
      conversationId !== null
        ? state.byConversation[conversationId]?.agent
        : (Object.values(state.pendingByPairing).find((each) => each.mindId === mindId)?.agent ??
          state.pendingByPairing[mindId]?.agent),
    ) ||
    (activePairing ? pairingRunnerName(activePairing) : "") ||
    "Claude Code";
  const menu = usePopoverMenu({ align: "end", side: "above" });
  const [seen, setSeen] = useState<{
    pairingId: string | null;
    client: AgentClientId | null;
    mode: string | null;
    chosen: boolean;
    yours: boolean;
    refused: string | null;
    offeredModes: readonly NoteMode[];
  }>({
    pairingId: null,
    client: null,
    mode: null,
    chosen: false,
    yours: false,
    refused: null,
    offeredModes: NOTE_MODES,
  });
  const [reads, setReads] = useState(0);
  // The mode a running request is in, as it names it, and each request's end bring it again.
  const running = useNoteAsks((state) => {
    const ask = conversationId !== null ? state.byConversation[conversationId] : undefined;
    return ask?.state === "working" ? (ask.mode ?? "") : null;
  });
  // A choice in another window, or the running request's answer to one, is read here too.
  useEffect(
    () =>
      core.on("agents.noteMode", (changed) => {
        if (
          (changed.conversationId === null && changed.mindId === "") ||
          (changed.conversationId === conversationId &&
            (conversationId !== null || changed.mindId === mindId))
        ) {
          setReads((count) => count + 1);
        }
      }),
    [mindId, conversationId],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as a run names its mode, as it ends, as one is chosen, and when the active pairing changes.
  useEffect(() => {
    if (activePairingId === null) {
      setSeen({
        pairingId: null,
        client: null,
        mode: null,
        chosen: false,
        yours: false,
        refused: null,
        offeredModes: NOTE_MODES,
      });
      return;
    }
    setSeen((prev) =>
      prev.pairingId === activePairingId
        ? prev
        : {
            pairingId: activePairingId,
            client: null,
            mode: null,
            chosen: false,
            yours: false,
            refused: null,
            offeredModes: NOTE_MODES,
          },
    );
    let current = true;
    core
      .noteModels(mindId, conversationId, activePairingId)
      .then(({ pairingId, client, mode, chosen, yours, refused, offeredModes }) => {
        if (current) {
          setSeen({
            pairingId: pairingId ?? null,
            client: client ?? null,
            mode,
            chosen,
            yours: yours === true,
            refused,
            offeredModes: offeredModes ?? NOTE_MODES,
          });
        }
      }, useAppStore.getState().reportError);
    return () => {
      current = false;
    };
  }, [mindId, conversationId, activePairingId, running, reads]);
  const mode = seen.mode;
  if (mode === null && !seen.yours) return null;
  const isClaude =
    seen.pairingId !== null
      ? seen.client === null || seen.client === "claude-code"
      : (activePairing?.client ?? "claude-code") === "claude-code";
  const offered = seen.offeredModes;
  const nameOf = (each: string) =>
    each === "never"
      ? t("noteAsk.mode.dontAsk")
      : NAMED.has(each)
        ? t(`noteAsk.mode.${each}` as MessageKey)
        : each;
  const aboutOf = (each: NoteMode) =>
    each === "auto" && !isClaude
      ? t("noteAsk.mode.auto.about.direct")
      : t(`noteAsk.mode.${each}.about` as MessageKey);
  const choose = (next: NoteMode | null) => {
    menu.close();
    core
      .chooseNoteMode(mindId, conversationId, next, activePairingId)
      .then(() => setReads((count) => count + 1))
      .catch(useAppStore.getState().reportError);
  };
  const refused = seen.refused
    ? t(
        `noteAsk.mode.refused.${REFUSED.has(seen.refused) ? seen.refused : "other"}` as MessageKey,
        { agent },
      )
    : null;
  const row = (
    testId: string,
    name: string,
    about: string,
    ticked: boolean,
    onPick: () => void,
    note?: string | null,
  ) => (
    <button
      key={testId}
      type="button"
      role="menuitemradio"
      data-testid={testId}
      aria-checked={ticked}
      onClick={onPick}
      className="note-column-model-item"
    >
      <span className="note-column-model-check">{ticked && <CheckLineIcon />}</span>
      <span className="flex min-w-0 flex-col items-start">
        <span className="text-ink">{name}</span>
        <span className="text-ink-meta">{about}</span>
        {note && <span className="text-ink-meta">{note}</span>}
      </span>
    </button>
  );
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="note-ask-mode-choice"
        data-mode={mode ?? ""}
        title={t("noteAsk.mode.title", { agent })}
        onMouseDown={(event) => event.preventDefault()}
        className="note-ask-model note-ask-model--button"
      >
        <span className="note-ask-model-name">
          {mode === null ? t("noteAsk.mode.yours") : nameOf(mode)}
        </span>
        <ChevronRightLineIcon className="flex-none rotate-90" aria-hidden="true" />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("noteAsk.mode.title", { agent })}
        data-testid="note-ask-modes"
        className={`${menuClass} max-w-80`}
      >
        {menu.open && (
          <>
            <p className={menuTitleClass}>{t("noteAsk.mode.title", { agent })}</p>
            {!seen.chosen &&
              (mode === null || !(offered as readonly string[]).includes(mode)) &&
              row(
                "note-ask-mode-yours",
                mode === null
                  ? t("noteAsk.mode.yours")
                  : `${nameOf(mode)} · ${t("noteAsk.mode.yours")}`,
                t("noteAsk.mode.yours.about", { agent }),
                true,
                () => menu.close(),
              )}
            {offered.map((each) =>
              row(
                `note-ask-mode-${each}`,
                nameOf(each),
                aboutOf(each),
                mode === each,
                () => choose(each),
                each === "auto" ? refused : null,
              ),
            )}
            {seen.chosen &&
              row(
                "note-ask-mode-yours",
                t("noteAsk.mode.yours"),
                t("noteAsk.mode.yours.about", { agent }),
                false,
                () => choose(null),
              )}
          </>
        )}
      </div>
    </>
  );
}
