export const messages = {
  "claim.courtDecision.body":
    "IncarnaMind can’t check that this case exists or says this. Check it in your legal research service before you rely on it.",
  "claim.courtDecision.held":
    "Quote found in your copy of the opinion ({document}, {location}). Not checked whether it was overruled or changed. Check it in your legal research service before you rely on it.",
  "claim.courtDecision.title": "This cites a court decision.",
} as const satisfies Record<string, string>;
