export const messages = {
  "claim.unsupported.covers.one":
    "Your Citation supports {covered}, not the parts about {uncovered}.",
  "claim.unsupported.covers.other":
    "Your Citations support {covered}, not the parts about {uncovered}.",
  "claim.unsupported.differs": "Your Documents say something different:",
  "claim.unsupported.documentsCover":
    "Your Documents support {covered}, not the parts about {uncovered}.",
  "claim.unsupported.dontMention": "Your Documents don’t mention: {parts}",
  "claim.unsupported.dontMention.separator": ", ",
  "claim.unsupported.noReason": "The check gave no reason",
  "claim.unsupported.notConfirmed":
    "A passage may say otherwise, but the check couldn’t confirm it.",
  "claim.unsupported.notFound": "I didn’t find this in “{scope}”.",
  "claim.unsupported.notFound.more": "I didn’t find this in “{scope}” or {count} more.",
  "claim.unsupported.ownWorkings": "Only your own working file says this.",
  "claim.unsupported.signDiffers":
    "The Document and this sentence disagree on whether this figure is positive or negative.",
  "claim.unsupported.unit": "The Document gives {amount}, not {figure}.",
  "claim.unsupported.unitsDiffer":
    "The quote gives another currency, unit or scale for this figure.",
  "claim.unsupported.unitsNotGiven":
    "The quote doesn’t state the currency, unit or scale for this figure.",
} as const satisfies Record<string, string>;
