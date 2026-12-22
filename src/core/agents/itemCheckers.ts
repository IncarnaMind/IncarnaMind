import type { OwnAiRunner } from "../adapters";
import { fileCheckIdOf } from "../answers/checks/fileChecks";
import { AGENT_CLIENT_IDS, type AgentPairing } from "../api";
import type { Consent } from "../consent";
import type { createHostedReach } from "./hostedReach";
import { serviceOf } from "./index";
import { ownAiClientOf } from "./ownRunPrompts";

export interface ItemCheckersOptions {
  runner: Pick<OwnAiRunner, "installed"> | undefined;
  hosted: Pick<ReturnType<typeof createHostedReach>, "checkAskable" | "checkHeldBack">;
  consent: Pick<Consent, "takenBack">;
  /** The installed programs that check this Note in its conversation. */
  inConversation(mindId: string): Promise<AgentPairing[]>;
}

/**
 * The User's programs that can check what `targetId` holds now: connected, allowed to read it and
 * installed, one a program, in the order Settings lists them (#4995).
 */
export const createItemCheckers =
  (options: ItemCheckersOptions) =>
  async (targetId: string): Promise<AgentPairing[]> => {
    const target = { kind: "note", targetId, scopeMindId: targetId, pressed: true } as const;
    const may: AgentPairing[] = [];
    for (const pairing of options.hosted.checkAskable(target)) {
      const client = ownAiClientOf(pairing);
      if (!client || may.some((each) => each.client === client)) continue;
      const held = options.hosted.checkHeldBack(pairing, target);
      // One connected before it was asked for this is asked at the press.
      const asksFirst =
        held === "taken-back" && !options.consent.takenBack("hosted-agents", serviceOf(pairing));
      if ((held === null || asksFirst) && (await options.runner?.installed(client))) {
        may.push(pairing);
      }
    }
    const isNote = fileCheckIdOf(targetId) === null;
    for (const pairing of isNote ? await options.inConversation(targetId) : []) {
      if (!may.some((each) => each.client === pairing.client)) may.push(pairing);
    }
    const at = ({ client }: AgentPairing) =>
      (AGENT_CLIENT_IDS as readonly (string | null)[]).indexOf(client);
    return may.sort((a, b) => at(a) - at(b));
  };
