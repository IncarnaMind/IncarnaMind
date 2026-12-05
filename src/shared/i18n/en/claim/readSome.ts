export const messages = {
  "claim.readSome.notFound": "I read {pages} of {of} pages in “{scope}” and didn’t find this.",
  "claim.readSome.notFound.one": "I read {pages} of 1 page in “{scope}” and didn’t find this.",
} as const satisfies Record<string, string>;
