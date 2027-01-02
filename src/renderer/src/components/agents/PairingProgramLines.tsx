import { useState } from "react";
import type { AgentPairing } from "../../../../core/api";
import { writeClipboardText } from "../../clipboard";
import { core } from "../../core";
import { useT } from "../../i18n";
import { useAppStore } from "../../store";
import { OpenExternallyIcon } from "../icons";
import { pairingInSentence } from "./agentWords";

const LINK = "rounded-sm text-accent underline-offset-2 hover:underline";

/** The program its entry starts has gone since it was connected, so it needs a Repair (#3644). */
export function PairingRepairLine({
  pairing,
  onRepaired,
}: {
  pairing: AgentPairing;
  onRepaired(): void;
}) {
  const t = useT();
  const reportError = useAppStore((state) => state.reportError);
  return (
    <span data-testid="agent-pairing-repair" className="block">
      {t("agents.pairing.repair.line", { agent: pairingInSentence(pairing, t) })}
      <span aria-hidden="true"> · </span>
      <button
        type="button"
        data-testid="agent-pairing-repair-button"
        onClick={() => core.repairAgent(pairing.id).then(onRepaired, reportError)}
        className={LINK}
      >
        {t("agents.pairing.repair")}
      </button>
    </span>
  );
}

/**
 * The program IncarnaMind starts for this AI isn't on the computer, as a Note's foot says when it
 * sends the User here (#4292); `installUrl`: where to get it.
 */
export function PairingMissingLine({
  pairing,
  installUrl,
}: {
  pairing: AgentPairing;
  installUrl: string | null;
}) {
  const t = useT();
  return (
    <span data-testid="agent-pairing-missing" className="block">
      {t("noteAsk.paused.unavailable.one", { agent: pairingInSentence(pairing, t) })}
      {installUrl && (
        <>
          <span aria-hidden="true"> · </span>
          <a
            href={installUrl}
            target="_blank"
            rel="noreferrer"
            data-testid="agent-pairing-install"
            className={`${LINK} inline-flex items-center gap-1`}
          >
            {t("agents.programs.installLink")}
            <OpenExternallyIcon className="size-3.5" />
          </a>
        </>
      )}
    </span>
  );
}

/**
 * Claude's desktop app never passes our instructions to the model, so only a line in the User's own
 * Claude settings makes it keep what it writes here unasked (#4047).
 */
export function PairingKeepHereLine() {
  const t = useT();
  const reportError = useAppStore((state) => state.reportError);
  const [copied, setCopied] = useState(false);
  return (
    <span data-testid="agent-pairing-keep-here" className="block">
      {t(copied ? "agents.pairing.keepHere.paste" : "agents.pairing.keepHere")}
      <span aria-hidden="true"> · </span>
      <button
        type="button"
        data-testid="agent-pairing-keep-here-copy"
        onClick={() =>
          writeClipboardText(t("agents.pairing.keepHere.line")).then(
            () => setCopied(true),
            reportError,
          )
        }
        className={LINK}
      >
        {copied ? t("agents.pairing.copied") : t("agents.pairing.keepHere.copy")}
      </button>
    </span>
  );
}
