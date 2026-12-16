import type {
  NoteTurn,
  NoteTurnProblem,
  NoteTurnRequestPayload,
  NoteTurnRestoreInput,
} from "../../core/api";

/** Whether an unsent turn's problem renders inline on its own conversation row (#822). */
export const isUnsentRowProblem = (problem: NoteTurnProblem | null | undefined): boolean =>
  problem === "too-much-for-program" || problem === "fix-too-much-for-program";

/** Latest unsent turn with a problem that belongs on the input pill (excludes open-column row problems). */
export function storedPreflightTurnOf(
  turns: readonly NoteTurn[] | null | undefined,
  storedRanAt: number,
  shownOpen: boolean,
): NoteTurn | undefined {
  return turns
    ?.slice(storedRanAt + 1)
    .filter(
      (each) =>
        each.outcome === "unsent" &&
        each.problem !== null &&
        (!shownOpen || !isUnsentRowProblem(each.problem)),
    )
    .at(-1);
}

/** Extracts the structured request payload stored on a turn so Undo restores it (#822). */
export function turnRequestPayload(
  turn: Partial<NoteTurnRequestPayload>,
): NoteTurnRequestPayload | undefined {
  if (!turn.fix && !turn.composed && !turn.fixAsk) return undefined;
  return {
    ...(turn.fix && { fix: turn.fix }),
    ...(turn.composed && { composed: turn.composed }),
    ...(turn.fixAsk && { fixAsk: true }),
  };
}

/** Snapshot of every Not sent turn field kept in the window so Undo restores the whole row (#822). */
export type DiscardableNoteTurn = Pick<NoteTurn, "id" | "request"> &
  Partial<
    Pick<
      NoteTurn,
      | "quote"
      | "purpose"
      | "fix"
      | "composed"
      | "fixAsk"
      | "mindTitle"
      | "problem"
      | "agent"
      | "client"
      | "limit"
      | "versions"
    >
  >;

export function turnRestoreInput(turn: Omit<DiscardableNoteTurn, "id">): NoteTurnRestoreInput {
  const payload = turnRequestPayload(turn);
  return {
    request: turn.request,
    ...(turn.quote !== undefined && turn.quote !== "" && { quote: turn.quote }),
    ...(turn.purpose !== undefined && { purpose: turn.purpose }),
    ...(payload !== undefined && { payload }),
    ...(turn.mindTitle !== undefined && turn.mindTitle !== "" && { mindTitle: turn.mindTitle }),
    ...(turn.problem !== undefined && turn.problem !== null && { problem: turn.problem }),
    ...(turn.agent !== undefined && turn.agent !== "" && { agent: turn.agent }),
    ...(turn.client !== undefined && { client: turn.client }),
    ...(turn.limit !== undefined && { limit: turn.limit }),
    ...(turn.versions !== undefined && { versions: turn.versions }),
  };
}
