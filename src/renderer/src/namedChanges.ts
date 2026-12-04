import { create } from "zustand";
import type { NamedChange } from "./changeFacts";

/** The paragraph each request at a Note's foot changed, by turn, once it is placed: for the line that says it and for Open. */
export const useNamedChanges = create<{
  byTurn: Readonly<Record<string, NamedChange>>;
  firstBlockByTurn: Readonly<Record<string, string>>;
}>(() => ({
  byTurn: {},
  firstBlockByTurn: {},
}));

export const rememberNamed = (turn: string, named: NamedChange): void =>
  useNamedChanges.setState((state) => ({ byTurn: { ...state.byTurn, [turn]: named } }));

export const rememberFirstBlock = (turn: string, blockId: string): void =>
  useNamedChanges.setState((state) => ({
    firstBlockByTurn: { ...state.firstBlockByTurn, [turn]: blockId },
  }));
