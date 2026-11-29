import { useLayoutEffect, useRef, useState } from "react";
import type { DataFlowId, DataKind, ExternalService, RegisteredDataFlow } from "../../../core/api";
import { formatDate } from "../../../shared/dates";
import { useCheckDecision } from "../checkDecision";
import { core } from "../core";
import { dataKindKey } from "../dataKinds";
import { useLanguage, useT } from "../i18n";
import {
  decisionOf,
  groupByService,
  inEffect,
  type ServiceGroup,
  type ServiceUse,
} from "../privacyServices";
import { useAppStore } from "../store";
import { type Undoable, useUndo } from "../undo";
import { DetailsLine } from "./DetailsLine";
import { ProviderDataUseNotice } from "./providers/ProviderDataUseNotice";
import { SettingsGroup, SettingsRow } from "./settings/SettingsGroup";
import { buttonStyle } from "./ui";

export const SERVICES_UNDO_PLACE = "settings:privacy:services";

/** A flow allowed before it sent more asks again, naming what it sends now that wasn't allowed. */
function sendsMoreLine(
  t: ReturnType<typeof useT>,
  added: readonly DataKind[],
  client: string | undefined,
): string {
  if (added.length === 0) return t("consent.settings.status.sendsMore");
  const what = added
    .map((kind) => t(dataKindKey(null, kind, client)))
    .join(t("consent.settings.status.sendsMoreWhat.separator"));
  return t("consent.settings.status.sendsMoreWhat", { what });
}

const reportError = (failure: unknown) => useAppStore.getState().reportError(failure);

interface Revoked {
  flow: DataFlowId;
  at: string;
}

async function revokeAll(service: string, uses: readonly ServiceUse[]): Promise<Revoked[]> {
  const revoked: Revoked[] = [];
  for (const use of uses) {
    const at = await core.revokeConsent(use.flow, service);
    if (at) revoked.push({ flow: use.flow, at });
  }
  return revoked;
}

async function restoreAll(service: string, revoked: readonly Revoked[]): Promise<void> {
  for (const { flow, at } of revoked) await core.restoreConsent(flow, service, at);
}

async function allowAll(service: string, uses: readonly ServiceUse[]): Promise<void> {
  for (const use of uses) await core.allowDataFlow(use.flow, service);
}

export function PrivacyServices({ flows }: { flows: readonly RegisteredDataFlow[] }) {
  return (
    <SettingsGroup role="list">
      {groupByService(flows).map((group) => (
        <ServiceItem key={group.service.id} group={group} />
      ))}
    </SettingsGroup>
  );
}

/** A button keeps its slot as the decision changes, so the focus stays on it. */
interface Action {
  slot: "first" | "second";
  label: string;
  testId: string;
  primary: boolean;
  run: () => Promise<void>;
}

function ServiceItem({ group }: { group: ServiceGroup }) {
  const t = useT();
  const language = useLanguage();
  const [busy, setBusy] = useState(false);
  const buttons = useRef<HTMLDivElement>(null);
  const invoked = useRef<HTMLButtonElement | null>(null);
  const stopping = useRef<string | null>(null);
  const { service, uses } = group;
  const decision = decisionOf(uses);

  // A consent change can remove the invoked button. Keep focus in this service unless the User
  // has already moved it elsewhere.
  useLayoutEffect(() => {
    const actionGone = invoked.current !== null && !invoked.current.isConnected;
    const useGone = stopping.current !== null && !uses.some((use) => use.flow === stopping.current);
    if (!actionGone && !useGone) return;
    invoked.current = null;
    if (useGone) stopping.current = null;
    if (document.activeElement?.isConnected && document.activeElement !== document.body) return;
    buttons.current?.querySelector("button")?.focus();
  });

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      reportError(failure);
    } finally {
      setBusy(false);
    }
  };
  const withConsent = (consent: ServiceUse["status"]["consent"]) =>
    uses.filter((use) => use.status.consent === consent);
  const stopped = async (stopping: readonly ServiceUse[], said: Undoable["said"]) => {
    let revoked = await revokeAll(service.id, stopping);
    if (revoked.length === 0) return;
    useUndo.getState().push({
      said,
      undo: () => restoreAll(service.id, revoked),
      redo: async () => {
        revoked = await revokeAll(service.id, stopping);
      },
      shownAt: SERVICES_UNDO_PLACE,
    });
  };
  const stop = () =>
    run(() =>
      stopped(uses.filter(inEffect), (words) =>
        words("privacy.flows.stopped", { service: service.name }),
      ),
    );
  const stopUse = (use: ServiceUse) =>
    run(() => {
      stopping.current = use.flow;
      return stopped([use], (words) =>
        use.status.byDefault
          ? words("privacy.flows.turnedOff", { flow: words(`consent.flow.${use.flow}`) })
          : words("privacy.flows.stoppedFlow", {
              flow: words(`consent.flow.${use.flow}`),
              service: service.name,
            }),
      );
    });
  const allow = () =>
    run(() =>
      allowAll(
        service.id,
        uses.filter((use) => !inEffect(use)),
      ),
    );
  const askAgain = () => run(() => revokeAll(service.id, withConsent("declined")));

  const when = (at: string | null) => (at ? formatDate(at, language) : null);
  const line = (() => {
    switch (decision.kind) {
      case "accepted": {
        const date = when(decision.at);
        if (!date) return t("consent.settings.status.accepted");
        return decision.chosen
          ? t("privacy.flows.chosen", { service: service.name, date })
          : t("privacy.flows.decided", { status: t("consent.settings.status.accepted"), date });
      }
      case "declined": {
        const date = when(decision.at);
        const status = t("consent.settings.status.declined");
        return date ? t("privacy.flows.decided", { status, date }) : status;
      }
      case "partly":
        return t("privacy.flows.partly");
      case "sendsMore":
        return sendsMoreLine(
          t,
          [...new Set(uses.flatMap((use) => use.status.added ?? []))],
          service.agentClient,
        );
      case "not-asked":
        return t("consent.settings.status.not-asked");
    }
  })();

  const allowUse = (use: ServiceUse) => void run(() => allowAll(service.id, [use]));

  const actions: Action[] = [];
  if (decision.kind === "accepted") {
    actions.push({
      slot: "first",
      label: t("consent.settings.revoke"),
      testId: "data-service-revoke",
      primary: false,
      run: stop,
    });
  } else {
    actions.push({
      slot: "first",
      label: t("privacy.flows.allow"),
      testId: "data-service-allow",
      primary: true,
      run: allow,
    });
    if (decision.kind === "partly") {
      actions.push({
        slot: "second",
        label: t("consent.settings.revoke"),
        testId: "data-service-revoke",
        primary: false,
        run: stop,
      });
    } else if (decision.kind === "declined") {
      actions.push({
        slot: "second",
        label: t("consent.settings.askAgain"),
        testId: "data-service-ask-again",
        primary: false,
        run: askAgain,
      });
    }
  }

  return (
    <SettingsRow
      role="listitem"
      data-testid="data-service"
      data-service-id={service.id}
      data-consent={decision.kind}
      label={service.name}
      detail={
        <>
          <DetailsLine
            testId="data-service-decision"
            details={
              <>
                <Uses
                  uses={uses}
                  service={service}
                  partly={decision.kind === "partly"}
                  onAllow={allowUse}
                  onStop={(use) => void stopUse(use)}
                />
                {service.agentClient === "opencode" && (
                  <p data-testid="data-service-opencode-servers" className="pt-1.5 text-ink-meta">
                    {t("agents.connect.opencodeServers")}
                  </p>
                )}
              </>
            }
          >
            {line}
          </DetailsLine>
          <ProviderDataUseNotice service={service} />
        </>
      }
      control={
        <div ref={buttons} className="contents">
          {actions.map((action) => (
            <button
              key={action.slot}
              type="button"
              data-testid={action.testId}
              aria-busy={busy}
              onClick={(event) => {
                invoked.current = event.currentTarget;
                void action.run();
              }}
              className={buttonStyle(action.primary ? "primary" : "secondary", "sm")}
            >
              {action.label}
            </button>
          ))}
        </div>
      }
    />
  );
}

const waitingStatus = (use: ServiceUse, t: ReturnType<typeof useT>, client?: string) =>
  use.status.consent === "declined"
    ? t("consent.settings.status.declined")
    : use.status.decidedAt !== null
      ? sendsMoreLine(t, use.status.added ?? [], client)
      : t("consent.settings.status.not-asked");

function Uses({
  uses,
  service: { name, agentClient },
  partly,
  onAllow,
  onStop,
}: {
  uses: readonly ServiceUse[];
  service: ExternalService;
  partly: boolean;
  onAllow(use: ServiceUse): void;
  onStop(use: ServiceUse): void;
}) {
  const t = useT();
  const language = useLanguage();
  const decision = useCheckDecision();
  // A service with one use has its button above: a second one would say the same.
  const eachOwn = uses.length > 1;
  return (
    <ul className="flex flex-col gap-2 pt-1.5">
      {uses.map((use) => {
        const allowed = inEffect(use);
        const waiting = partly && !allowed;
        const flow = t(`consent.flow.${use.flow}`);
        // On by default, the User allowed nothing by an act: the line says what it rests on, and
        // since when it has been used, never that they allowed it (#3118).
        const { byDefault = false, decidedAt } = use.status;
        const stop = byDefault ? "privacy.flows.turnOff" : "consent.settings.revoke";
        return (
          <li
            key={use.flow}
            data-testid="data-flow"
            data-flow-id={use.flow}
            data-consent={use.status.consent}
          >
            <p className="text-ink">{flow}</p>
            <ul aria-label={t("privacy.flows.sends")} className="list-disc pl-4">
              {use.sends.map((kind) => (
                <li key={kind}>{t(dataKindKey(null, kind, agentClient))}</li>
              ))}
            </ul>
            {use.flow === "decision-checks" && decision?.maker && (
              <p data-testid="data-flow-maker" className="text-ink-meta">
                {t("privacy.flows.maker", {
                  model: decision.model.name,
                  maker: decision.maker,
                  service: name,
                })}
              </p>
            )}
            {eachOwn && (
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                {waiting && (
                  <span className="text-ink-meta">{waitingStatus(use, t, agentClient)}</span>
                )}
                {byDefault && (
                  <span data-testid="data-flow-by-default" className="text-ink-meta">
                    {decidedAt
                      ? t("privacy.flows.byDefault.since", {
                          service: name,
                          date: formatDate(decidedAt, language),
                        })
                      : t("privacy.flows.byDefault.unused", { service: name })}
                  </span>
                )}
                <button
                  type="button"
                  data-testid={allowed ? "data-flow-revoke" : "data-flow-allow"}
                  aria-label={t(
                    byDefault
                      ? "privacy.flows.turnOffFlow"
                      : allowed
                        ? "privacy.flows.stopFlow"
                        : "privacy.flows.allowFlow",
                    { flow },
                  )}
                  onClick={() => (allowed ? onStop(use) : onAllow(use))}
                  className={buttonStyle("secondary", "sm")}
                >
                  {t(allowed ? stop : "privacy.flows.allow")}
                </button>
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
