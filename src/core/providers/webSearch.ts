/**
 * Per-search web search fee schedule used when estimating runs (`../cost/meter`).
 */

import type { ChatProviderKind, Money } from "../api";

const SEARCH_FEES: Partial<Record<ChatProviderKind, Money>> = {
  anthropic: { currency: "USD", amount: 0.01 },
  openai: { currency: "USD", amount: 0.01 },
  chatgpt: { currency: "USD", amount: 0.01 },
  openrouter: { currency: "USD", amount: 0.007 },
};

/** What one search costs with a provider of this kind; undefined for one with no web search. */
export const searchFeeOf = (kind: ChatProviderKind): Money | undefined => SEARCH_FEES[kind];
