import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ALL_SHARED_ID, type ConsentRequest } from "../../../core/api";
import { CHATGPT_SERVICE } from "../../../core/providers/chatgpt/service";
import { useAgentPairings } from "../agentNote";
import { core } from "../core";
import { dataKindKey } from "../dataKinds";
import { errorMessage } from "../errors";
import { useGap, useT } from "../i18n";
import { consentPurposeKey } from "../opencodeHosted";
import { repeatedClick } from "../repeatedClick";
import { useAppStore } from "../store";
import { ProblemLine } from "./ProblemLine";
import { ProviderDataUseNotice } from "./providers/ProviderDataUseNotice";
import {
  buttonClass,
  dialogActionsClass,
  dialogBodyClass,
  dialogFrameClass,
  dialogTextClass,
  dialogTitleClass,
  hintClass,
  primaryButtonClass,
  ruledListClass,
} from "./ui";
import { useModal } from "./useModal";

/**
 * Asks before data leaves the machine: the core raises a consent request
 * before the first request on a flow, and waits. It lists what the flow sends
 * and to whom. The User must choose; Esc doesn't dismiss it.
 */
export function ConsentDialog() {
  const t = useT();
  const gap = useGap();
  const pairings = useAgentPairings();
  const [queue, setQueue] = useState<ConsentRequest[]>([]);
  const [failed, setFailed] = useState<{ requestId: string; words: string } | null>(null);
  const resolved = useRef(new Set<string>());

  useEffect(() => {
    const add = (requests: readonly ConsentRequest[]) =>
      setQueue((current) => [
        ...current,
        ...requests.filter((request) =>
          current.every((queued) => queued.requestId !== request.requestId),
        ),
      ]);
    const stopRequested = core.on("consent.requested", (request) => add([request]));
    const stopResolved = core.on("consent.resolved", ({ requestId }) => {
      resolved.current.add(requestId);
      setQueue((current) => current.filter((request) => request.requestId !== requestId));
      setFailed((current) => (current?.requestId === requestId ? null : current));
    });
    // Requests raised before this window was listening.
    core.listConsentRequests().then(add, () => undefined);
    return () => {
      stopRequested();
      stopResolved();
    };
  }, []);

  const request = queue[0];
  const problem = failed && failed.requestId === request?.requestId ? failed.words : null;
  const decline = useRef<HTMLButtonElement>(null);
  const dialog = useModal(request !== undefined, { initialFocus: decline });
  // One request may follow another in the same dialog, and a second Enter or the second click of a
  // double click must not allow what wasn't read (#5175).
  const asked = request?.requestId;
  useLayoutEffect(() => {
    if (asked) decline.current?.focus();
  }, [asked]);

  const respond = async (accept: boolean) => {
    if (!request) return;
    setFailed(null);
    setQueue((current) => current.filter((queued) => queued.requestId !== request.requestId));
    try {
      await core.respondToConsent(request.requestId, accept);
    } catch (failure) {
      // The core ends the request on a No, kept or not, and on a Yes it could keep.
      if (!accept || resolved.current.has(request.requestId)) {
        useAppStore.getState().reportError(failure);
        return;
      }
      setQueue((current) => [
        request,
        ...current.filter((queued) => queued.requestId !== request.requestId),
      ]);
      setFailed({ requestId: request.requestId, words: errorMessage(failure, t) });
    }
  };

  const isHostedAgent = request?.flow.id === "hosted-agents";
  // Starting the User's own Codex, which reads their own instructions file in those runs (#3639).
  const codexRun = isHostedAgent && request.flow.service.agentClient === "codex";
  // Starting the User's own OpenCode, whose default uses opencode.ai when no model is set up (#3653).
  const openCodeRun = isHostedAgent && request.flow.service.agentClient === "opencode";
  const service = request?.flow.service.name ?? "";
  const purpose = request ? t(consentPurposeKey(request.flow)) : "";
  const isFirstAsk = request !== undefined && request.newKinds.length === request.flow.sends.length;
  const pairing = isHostedAgent
    ? (pairings?.find((each) => `agent:${each.id}` === request.flow.service.id) ?? null)
    : null;
  const allShared = !pairing || pairing.folderIds.includes(ALL_SHARED_ID);
  const canWrite = pairing ? pairing.propose : true;
  const hostedLineKey = allShared
    ? canWrite
      ? "agents.connect.reads.all.write"
      : "agents.connect.reads.all"
    : canWrite
      ? "agents.connect.reads.scoped.write"
      : "agents.connect.reads.scoped";

  const intro = (
    <p className={`${dialogTextClass} shrink-0`}>
      {t(isFirstAsk ? "consent.dialog.body" : "consent.dialog.bodyMore", { purpose, service })}
    </p>
  );
  const sends = request && (
    <>
      <ul className={ruledListClass}>
        {request.newKinds.map((kind) => (
          <li key={kind} className="py-2 text-ui text-ink">
            {t(dataKindKey(request.flow.id, kind, request.flow.service.agentClient))}
          </li>
        ))}
      </ul>
      <ProviderDataUseNotice service={request.flow.service} />
    </>
  );
  const note = (
    <p className={`${hintClass} shrink-0`}>
      {t("consent.dialog.note")}
      {gap(t("consent.dialog.note"), t("privacy.changeAnyTime"))}
      {t("privacy.changeAnyTime")}
    </p>
  );

  return (
    <dialog
      ref={dialog}
      data-testid="consent-dialog"
      aria-labelledby="consent-title"
      onCancel={(event) => event.preventDefault()}
      className={`${dialogFrameClass} max-h-[calc(100vh-48px)] max-w-[calc(100vw-48px)] w-[30rem] overflow-hidden open:flex open:flex-col`}
    >
      {request && (
        <div className={`${dialogBodyClass} min-h-0 flex-1 overflow-hidden`}>
          {problem && <ProblemLine testId="consent-problem">{problem}</ProblemLine>}
          <h2 id="consent-title" className={`${dialogTitleClass} shrink-0`}>
            {t("consent.dialog.title", { service })}
          </h2>
          {isHostedAgent ? (
            <>
              <p data-testid="consent-hosted-line" className={`${dialogTextClass} shrink-0`}>
                {t(hostedLineKey, { agent: service })}
              </p>
              {openCodeRun && (
                <p data-testid="consent-opencode-note" className={`${dialogTextClass} shrink-0`}>
                  {t("agents.connect.opencodeServers")}
                </p>
              )}
              <details
                key={request.requestId}
                data-testid="consent-details"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <summary
                  data-testid="consent-details-toggle"
                  className="shrink-0 cursor-pointer text-ui leading-5 text-ink-secondary"
                >
                  {t("agents.connect.details")}
                </summary>
                <div className="mt-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                  {intro}
                  {sends}
                  {codexRun && (
                    <p data-testid="consent-codex-note" className={dialogTextClass}>
                      {t("agents.connect.codexInstructions")}
                    </p>
                  )}
                  {note}
                </div>
              </details>
            </>
          ) : (
            <>
              <div className="flex min-h-0 flex-1 flex-col gap-2">
                {intro}
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                  {sends}
                  {request.flow.service.id === CHATGPT_SERVICE.id && (
                    <p data-testid="consent-chatgpt-note" className={dialogTextClass}>
                      {t("chatgpt.consent.note")}
                    </p>
                  )}
                </div>
              </div>
              {note}
            </>
          )}
          <div className={`${dialogActionsClass} shrink-0`}>
            <button
              ref={decline}
              type="button"
              data-testid="consent-decline"
              onClick={() => void respond(false)}
              className={buttonClass}
            >
              {t("consent.dialog.decline")}
            </button>
            <button
              type="button"
              data-testid="consent-allow"
              onClick={(event) => {
                if (!repeatedClick(event)) void respond(true);
              }}
              className={primaryButtonClass}
            >
              {t("consent.dialog.allow")}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
