export const messages = {
  "share.card.chart": "Source of the Chart: {source}",
  "share.card.checked": "as of {date}",
  "share.card.close": "Close",
  "share.card.label": "Citation {number}: {source}",
  "share.card.missing": "The source wasn’t available when this was shared",
  "share.card.page": "page {range}",
  "share.card.pagePicture":
    "A picture of this part of the page. The whole Document isn’t in this file.",
  "share.card.pages": "pages {range}",
  "share.card.part": "Only this part of the Document is in this file.",
  "share.card.pictureAlt": "Picture of {source}",
  "share.card.row": "Row {row}",
  "share.card.slidePicture": "A picture of this slide. The whole Document isn’t in this file.",
  "share.card.swipe": "Swipe down or tap outside to close.",
  "share.card.unchecked": "Not checked when this was shared",
  "share.card.unsupported": "Unsupported by the Documents checked",
  "share.page.about":
    "Each Citation’s card shows its quote, where it is, and what the check found.",
  "share.page.checkedLine": "Citations checked with IncarnaMind",
  "share.page.found.all": "Every quote was found on its page, checked on {date}.",
  "share.page.found.none.one":
    "Checked on {date}: the quote wasn’t found on its page. Its card says why.",
  "share.page.found.none.other":
    "Checked on {date}: none of the {total} quotes was found on its page. Each Citation’s card says why.",
  "share.page.found.some":
    "Checked on {date}: {found} of {total} quotes found on their pages. Each other Citation’s card says why.",
  "share.page.made": "Made with IncarnaMind",
  "share.page.notes": "Notes",
  "share.page.shared": "Shared from IncarnaMind · {date}",
} as const satisfies Record<string, string>;
