import { useEffect, useRef, useState } from "react";
import type { NoteModel } from "../../../../core/api";
import { core } from "../../core";
import { useT } from "../../i18n";
import { modelDescriptionOf } from "../../opencodeHosted";
import { useBackgroundAgent, useNoteAsks, useNoteTrails } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { CheckLineIcon, ChevronRightLineIcon } from "../icons";
import { menuClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { shortModel } from "./NoteColumn";

/**
 * The model this conversation runs on, inside its input before Send (#3677, #3731), from the list
 * the User's AI gave a request's run: follows the conversation across Notes, and shows nothing
 * until a request has run since IncarnaMind started. While a request runs it shows the model and
 * can't be changed.
 */
export function NoteModelChoice({
  mindId,
  conversationId,
  busy,
}: {
  mindId: string;
  conversationId: string | null;
  busy: boolean;
}) {
  const t = useT();
  const activePairingId = useBackgroundAgent(mindId)?.id ?? null;
  const [resolved, setResolved] = useState<{
    requestedPairingId: string | null;
    requestedConversationId: string | null;
    pairingId: string | null;
    models: readonly NoteModel[];
    chosenModel: string | null;
    ran: string | null;
  }>({
    requestedPairingId: null,
    requestedConversationId: null,
    pairingId: null,
    models: [],
    chosenModel: null,
    ran: null,
  });
  const prevTarget = useRef<{ pairingId: string | null; conversationId: string | null }>({
    pairingId: activePairingId,
    conversationId,
  });
  const [reads, setReads] = useState(0);
  const menu = usePopoverMenu({ align: "end", side: "above" });
  // A run hears the list before it names its model, so each run that names one, and each that
  // ends, may bring a list.
  const runsNamed = useNoteTrails(
    (state) => Object.values(state.byTurn).filter((trail) => trail.model !== null).length,
  );
  const ended = useNoteAsks((state) =>
    conversationId !== null ? state.byConversation[conversationId]?.state !== "working" : true,
  );
  useEffect(
    () =>
      core.on("agents.noteModel", (changed) => {
        if (
          (changed.conversationId === null && changed.mindId === null) ||
          (changed.conversationId === conversationId &&
            (changed.mindId === null || changed.mindId === mindId))
        ) {
          setReads((count) => count + 1);
        }
      }),
    [mindId, conversationId],
  );
  useEffect(() => {
    if (busy && menu.open) menu.close();
  }, [busy, menu]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as each run names its model, as it ends, as one is chosen, and when the active pairing changes.
  useEffect(() => {
    if (
      prevTarget.current.pairingId !== activePairingId ||
      prevTarget.current.conversationId !== conversationId
    ) {
      prevTarget.current = { pairingId: activePairingId, conversationId };
      if (menu.open) menu.close({ instant: true });
    }
    if (activePairingId === null) {
      setResolved({
        requestedPairingId: null,
        requestedConversationId: null,
        pairingId: null,
        models: [],
        chosenModel: null,
        ran: null,
      });
      return;
    }
    setResolved((prev) =>
      prev.requestedPairingId === activePairingId && prev.requestedConversationId === conversationId
        ? prev
        : {
            requestedPairingId: activePairingId,
            requestedConversationId: conversationId,
            pairingId: null,
            models: [],
            chosenModel: null,
            ran: null,
          },
    );
    let current = true;
    core
      .noteModels(mindId, conversationId, activePairingId)
      .then(({ pairingId, models: listed, chosenModel, ran: last }) => {
        if (!current) return;
        setResolved({
          requestedPairingId: activePairingId,
          requestedConversationId: conversationId,
          pairingId: pairingId ?? activePairingId,
          models: listed,
          chosenModel: chosenModel ?? null,
          ran: last,
        });
      }, useAppStore.getState().reportError);
    return () => {
      current = false;
    };
  }, [mindId, conversationId, activePairingId, runsNamed, ended, reads]);
  const { models, chosenModel: chosen, ran } = resolved;
  if (models.length === 0) return null;
  // With none chosen, the model that last ran here, and none until one has: the User's own setting
  // may name another than the list's first, which is the agent's general default.
  const picked = models.find((each) => each.value === chosen);
  const current = picked ?? models.find((each) => ran !== null && each.resolvedModel === ran);
  const label = picked
    ? picked.resolvedModel
      ? shortModel(picked.resolvedModel)
      : picked.displayName
    : ran
      ? shortModel(ran)
      : t("noteAsk.modelNone");
  const named = `${t("noteColumn.model")}: ${label}`;
  if (models.length === 1) {
    return (
      <span data-testid="note-ask-model-only" className="note-ask-model" title={named}>
        <span className="note-ask-model-name">{label}</span>
      </span>
    );
  }
  return (
    <>
      <button
        {...menu.buttonProps}
        type="button"
        data-testid="note-ask-model"
        aria-label={named}
        title={busy ? t("noteAsk.modelBusy") : named}
        disabled={busy}
        onMouseDown={(event) => event.preventDefault()}
        className="note-ask-model note-ask-model--button"
      >
        <span className="note-ask-model-name">{label}</span>
        <ChevronRightLineIcon className="flex-none rotate-90" aria-hidden="true" />
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={t("noteColumn.model")}
        data-testid="note-ask-models"
        className={menuClass}
      >
        {menu.open &&
          models.map((each) => (
            <button
              key={each.value}
              type="button"
              role="menuitemradio"
              aria-checked={each.value === current?.value}
              onClick={() => {
                menu.close();
                const targetPairingId = resolved.pairingId;
                if (!targetPairingId) return;
                core
                  .chooseNoteModel(mindId, conversationId, each.value, targetPairingId)
                  .then(() => setReads((count) => count + 1))
                  .catch(useAppStore.getState().reportError);
              }}
              className="note-column-model-item"
            >
              <span className="note-column-model-check">
                {each.value === current?.value && <CheckLineIcon />}
              </span>
              <span className="flex min-w-0 flex-col items-start">
                <span className="text-ink">{each.displayName}</span>
                <span className="text-ink-meta">{modelDescriptionOf(each, t)}</span>
              </span>
            </button>
          ))}
      </div>
    </>
  );
}
