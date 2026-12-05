import { create } from "zustand";
import type { NamedChange } from "./changeFacts";

export const turnBlocksKey = (turn: string, mindId: string): string => `${turn}\0${mindId}`;

/**
 * The paragraph each request at a Note's foot changed, by turn, once it is placed: for the line
 * that says it, and the ordered Block ids touched by the turn in each Note (keeping the first
 * application first, never overwritten by later ones) for Open.
 */
export const useNamedChanges = create<{
  byTurn: Readonly<Record<string, NamedChange>>;
  blocksByTurn: Readonly<Record<string, readonly string[]>>;
}>(() => ({
  byTurn: {},
  blocksByTurn: {},
}));

export const rememberNamed = (turn: string, named: NamedChange): void =>
  useNamedChanges.setState((state) => ({ byTurn: { ...state.byTurn, [turn]: named } }));

export const rememberTurnBlocks = (
  turn: string,
  mindId: string,
  blockIds: readonly string[],
): void => {
  if (blockIds.length === 0) return;
  const key = turnBlocksKey(turn, mindId);
  useNamedChanges.setState((state) => {
    const existing = state.blocksByTurn[key] ?? [];
    const merged = [...existing];
    for (const id of blockIds) {
      if (id && !merged.includes(id)) merged.push(id);
    }
    if (merged.length === existing.length) return state;
    return { blocksByTurn: { ...state.blocksByTurn, [key]: merged } };
  });
};
