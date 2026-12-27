import type { MindContent } from "../../mindContent";
import type { PreparedChatModel } from "../../providers/chat";
import { settledByWall } from "./builtInWall";
import type { DecisionReader } from "./decisionFirst";
import { guardedCheckModel } from "./liveCheckModel";
import { mayHoldWithheld } from "./liveCheckNote";
import { type OutsideWallGate, type OutsideWallOmit, outsideWallOmit } from "./outsideWall";
import type { SelectedSentence } from "./sentences";

export function liveSortGate(
  mindId: string,
  content: Pick<MindContent, "read">,
  gateFor: ((mindId: string) => OutsideWallGate | null) | undefined,
  lines: readonly SelectedSentence[],
  original?: OutsideWallOmit,
) {
  let changed = false;
  const hasCitations = lines.some((line) => line.cited.length > 0);
  const ensure = () => {
    const gate = gateFor?.(mindId) ?? null;
    if (!gate) return;
    if (!hasCitations && !content.read(mindId, mayHoldWithheld)) return;
    const omit = content.read(mindId, (blocks) => outsideWallOmit(blocks, gate));
    if (
      lines.some((line) => settledByWall(line, gate)) ||
      (omit && [...omit.elements].some((element) => !original?.elements.has(element)))
    ) {
      changed = true;
      throw new Error("A Document is no longer available to this check.");
    }
  };
  return {
    changed: () => changed,
    model: (prepared: PreparedChatModel): PreparedChatModel => ({
      ...prepared,
      model: guardedCheckModel(prepared.model, ensure),
    }),
    decision: (reader: DecisionReader): DecisionReader => ({
      ...reader,
      ask: (state, questions, signal) => {
        try {
          ensure();
        } catch (error) {
          if (!changed) throw error;
          return Promise.resolve(null);
        }
        return reader.ask(state, questions, signal, ensure);
      },
    }),
  };
}
