export const messages = {
  "error.reference.notDoi": "“{text}” isn’t a DOI.",
  "error.reference.notYear": "“{text}” isn’t a year or a date.",
  "error.reference.tooLong": "A reference’s field can’t be longer than {max} characters.",
} as const satisfies Record<string, string>;
