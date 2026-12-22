export const messages = {
  "error.history.gone": "That version is no longer kept.",
  "error.redline.noEarlierVersion": "No earlier version of this Word file is kept to compare.",
  "error.redline.documentId": "A Document id must be a non-empty string.",
  "error.redline.currentGone":
    "The Word file isn’t where it was, so its versions can’t be compared.",
  "error.redline.notRight": "These two versions can’t be compared as changes to review.",
  "error.versions.unknownTarget": "That item’s version list couldn’t be opened.",
  "error.versions.unknownVersion": "That version wasn’t found.",
  "error.versions.noCompare": "This item doesn’t support word-by-word comparison.",
  "error.versions.cannotPutBack": "This version can’t be put back.",
  "error.versions.cannotRename": "Only note versions can be named.",
} as const satisfies Record<string, string>;
