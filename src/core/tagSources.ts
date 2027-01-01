import { isTagColour } from "../shared/tagColours";
import type { TagAsShown } from "./api";
import { InvalidInputError, isRecord } from "./errors";

/** The Tags whose source a restore puts back, from its `tagSources` option. */
export function parseTagSources(
  options: unknown,
): { tagId: string; madeByUser: boolean; expected: TagAsShown }[] {
  if (!isRecord(options) || options.tagSources === undefined) return [];
  if (!Array.isArray(options.tagSources))
    throw new InvalidInputError("restore's tagSources must be a list.");
  return options.tagSources.map((each) => {
    if (
      !isRecord(each) ||
      typeof each.tagId !== "string" ||
      each.tagId === "" ||
      typeof each.madeByUser !== "boolean" ||
      !isRecord(each.expected) ||
      typeof each.expected.name !== "string" ||
      typeof each.expected.description !== "string" ||
      !isTagColour(each.expected.colour)
    ) {
      throw new InvalidInputError(
        "A Tag source says which Tag, whether it was the User's, and what it showed.",
      );
    }
    return {
      tagId: each.tagId,
      madeByUser: each.madeByUser,
      expected: {
        name: each.expected.name,
        description: each.expected.description,
        colour: each.expected.colour,
      },
    };
  });
}
