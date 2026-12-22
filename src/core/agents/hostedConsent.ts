import type { AgentPairing, DataKind } from "../api";
import type { Consent } from "../consent";
import { ConsentDeclinedError } from "../errors";
import { agentServiceOf } from "./index";

/** Whether the User's consent lets IncarnaMind start this agent to send `sends`, asking once if not. */
export const createHostedConsent =
  (consent: Pick<Consent, "takenBack" | "ensure">) =>
  async (pairing: AgentPairing, sends: readonly DataKind[]): Promise<boolean> => {
    const service = agentServiceOf(pairing);
    // Taken back in Settings › Privacy: the job goes by the link until the User allows it again.
    if (consent.takenBack("hosted-agents", service)) return false;
    try {
      await consent.ensure("hosted-agents", service, sends);
      return true;
    } catch (error) {
      if (error instanceof ConsentDeclinedError) return false;
      throw error;
    }
  };
