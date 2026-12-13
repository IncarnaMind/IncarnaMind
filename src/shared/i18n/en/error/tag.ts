export const messages = {
  "error.tag.descriptionTooLong": "A Tag’s description can’t be longer than {max} characters.",
  "error.tag.mergeIntoItself": "A Tag can’t be merged into itself.",
  "error.tag.mergeTwice": "A Tag can’t merge into two Tags at once, or be kept and merged away.",
  "error.tag.nameEmpty": "A Tag’s name can’t be empty.",
  "error.tag.nameTaken": "There is already a Tag named “{name}”.",
  "error.tag.nameTooLong": "A Tag’s name can’t be longer than {max} characters.",
  "error.tag.notFound": "That Tag doesn’t exist or has been deleted.",
} as const satisfies Record<string, string>;
