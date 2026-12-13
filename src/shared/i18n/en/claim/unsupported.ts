export const messages = {
  "claim.unsupported.covers.one":
    "Your Citation supports {covered}, not the parts about {uncovered}.",
  "claim.unsupported.covers.other":
    "Your Citations support {covered}, not the parts about {uncovered}.",
  "claim.unsupported.currency.covered": "the amount, {amount}",
  "claim.unsupported.currency.reason": "The Document gives {amount} without a currency.",
  "claim.unsupported.currency.uncovered": "the currency ({currency})",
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
  "claim.unsupported.otherMeasure": "The Document gives {amount} for {measure}, not for {claimed}.",
  "claim.unsupported.ownWorkings": "Only your own working file says this.",
  "claim.unsupported.scale.uncovered": "the currency, unit or scale in {figure}",
  "claim.unsupported.signDiffers":
    "The Document and this sentence disagree on whether this figure is positive or negative.",
  "claim.unsupported.unit": "The Document gives {amount}, not {figure}.",
  "claim.unsupported.unit.library": "Your Library has {amount}, not {figure}.",
  "claim.unsupported.unitsDiffer":
    "The quote gives another currency, unit or scale for this figure.",
  "claim.unsupported.unitsMayDiffer": "Units may differ: the source gives {amount}",
  "claim.unsupported.unitsNotGiven":
    "The quote doesn’t state the currency, unit or scale for this figure.",
  "claim.unsupported.whichDollar": "“{document}” gives “{amount}” without saying which currency",
  "claim.unsupported.yuanSign": "“{document}” gives “{amount}”, and in Chinese text ¥ means 人民币",
} as const satisfies Record<string, string>;
