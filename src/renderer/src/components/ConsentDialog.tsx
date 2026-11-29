import { useEffect, useRef, useState } from "react";
import type { ConsentRequest } from "../../../core/api";
import { CHATGPT_SERVICE } from "../../../core/providers/chatgpt/service";
import { OPENCODE_HOSTED_SERVICE } from "../../../shared/opencodeModel";
import { core } from "../core";
import { dataKindKey } from "../dataKinds";
import { useGap, useT } from "../i18n";
import { consentPurposeKey, openCodeHostedConsentBody } from "../opencodeHosted";
import { useAppStore } from "../store";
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
  const [queue, setQueue] = useState<ConsentRequest[]>([]);

  useEffect(() => {
    const add = (requests: readonly ConsentRequest[]) =>
      setQueue((current) => [
        ...current,
        ...requests.filter((request) =>
          current.every((queued) => queued.requestId !== request.requestId),
        ),
      ]);
    const stopRequested = core.on("consent.requested", (request) => add([request]));
    const stopResolved = core.on("consent.resolved", ({ requestId }) =>
      setQueue((current) => current.filter((request) => request.requestId !== requestId)),
    );
    // Requests raised before this window was listening.
    core.listConsentRequests().then(add, () => undefined);
    return () => {
      stopRequested();
      stopResolved();
    };
  }, []);

  const request = queue[0];
  const decline = useRef<HTMLButtonElement>(null);
  const dialog = useModal(request !== undefined, { initialFocus: decline });

  const respond = async (accept: boolean) => {
    if (!request) return;
    setQueue((current) => current.filter((queued) => queued.requestId !== request.requestId));
    try {
      await core.respondToConsent(request.requestId, accept);
    } catch (failure) {
      useAppStore.getState().reportError(failure);
    }
  };

  const openCodeHosted = request?.flow.service.id === OPENCODE_HOSTED_SERVICE.id;
  // Starting the User's own Codex, which reads their own instructions file in those runs (#3639).
  const codexRun =
    request?.flow.id === "hosted-agents" && request.flow.service.agentClient === "codex";
  const service = request?.flow.service.name ?? "";
  const purpose = request ? t(consentPurposeKey(request.flow)) : "";
  const isFirstAsk = request !== undefined && request.newKinds.length === request.flow.sends.length;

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
          <h2 id="consent-title" className={`${dialogTitleClass} shrink-0`}>
            {openCodeHosted
              ? t("consent.dialog.opencodeHosted.title")
              : t("consent.dialog.title", { service })}
          </h2>
          {openCodeHosted ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
              <p data-testid="consent-opencode-hosted-body" className={dialogTextClass}>
                {openCodeHostedConsentBody(request.model, t)}
              </p>
              <p className={dialogTextClass}>{t("consent.dialog.opencodeHosted.sends")}</p>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <p className={`${dialogTextClass} shrink-0`}>
                {t(isFirstAsk ? "consent.dialog.body" : "consent.dialog.bodyMore", {
                  purpose,
                  service,
                })}
              </p>
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                {/* What it sends: rows split by rules. */}
                <ul className={ruledListClass}>
                  {request.newKinds.map((kind) => (
                    <li key={kind} className="py-2 text-ui text-ink">
                      {t(dataKindKey(request.flow.id, kind, request.flow.service.agentClient))}
                    </li>
                  ))}
                </ul>
                <ProviderDataUseNotice service={request.flow.service} />
                {request.flow.id === "connectors" && (
                  <p className={dialogTextClass}>
                    {/* A local Connector's service is "connector:<id>"; a remote one's is its server's origin. */}
                    {request.flow.service.id.startsWith("connector:")
                      ? t("connectors.consent.note")
                      : t("remoteConnectors.consent.note")}
                  </p>
                )}
                {request.flow.service.id === CHATGPT_SERVICE.id && (
                  <p data-testid="consent-chatgpt-note" className={dialogTextClass}>
                    {t("chatgpt.consent.note")}
                  </p>
                )}
                {codexRun && (
                  <p data-testid="consent-codex-note" className={dialogTextClass}>
                    {t("agents.connect.codexInstructions")}
                  </p>
                )}
              </div>
            </div>
          )}
          <p className={`${hintClass} shrink-0`}>
            {t("consent.dialog.note")}
            {gap(t("consent.dialog.note"), t("privacy.changeAnyTime"))}
            {t("privacy.changeAnyTime")}
          </p>
          <div className={`${dialogActionsClass} shrink-0`}>
            <button
              ref={decline}
              type="button"
              data-testid="consent-decline"
              onClick={() => void respond(false)}
              className={buttonClass}
            >
              {openCodeHosted
                ? t("consent.dialog.opencodeHosted.decline")
                : t("consent.dialog.decline")}
            </button>
            <button
              type="button"
              data-testid="consent-allow"
              onClick={() => void respond(true)}
              className={primaryButtonClass}
            >
              {openCodeHosted
                ? t("consent.dialog.opencodeHosted.allow")
                : t("consent.dialog.allow")}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
