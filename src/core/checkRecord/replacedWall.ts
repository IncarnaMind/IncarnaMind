import type { CitationAttributes } from "../api";
import { isWallBlocked, type WallGate } from "./wallGate";

/**
 * Gates a supported mark's confirmed `replaced` quotes against walls and reach (#4376): any quote
 * behind a wall, outside reach, or gone under a wall is omitted and marks `blocked`, so the card
 * and check record withhold the replaced quote, its Document name, and the explanation.
 */
export function gateReplacedQuotes(
  replaced: readonly CitationAttributes[] | undefined,
  gate: WallGate,
): { visible: CitationAttributes[]; blocked: boolean } {
  if (!replaced?.length) return { visible: [], blocked: false };
  const visible: CitationAttributes[] = [];
  let blocked = false;
  for (const citation of replaced) {
    const outcome = gate.checkCitation(citation);
    if (isWallBlocked(outcome) || !outcome.hasIdentity) {
      blocked = true;
      continue;
    }
    visible.push(citation);
  }
  return { visible, blocked };
}
