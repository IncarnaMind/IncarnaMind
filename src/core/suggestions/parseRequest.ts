import type { SuggestionRequest } from "../api";
import { InvalidInputError, isRecord } from "../errors";
import { parseIds, parseMindId } from "../minds";

export function parseRequest(input: unknown): SuggestionRequest {
  if (!isRecord(input)) throw new InvalidInputError("suggestNext expects an object.");
  const { requestId, paragraph, scope } = input;
  if (typeof requestId !== "string" || requestId === "") {
    throw new InvalidInputError("A suggestion request needs an id.");
  }
  if (typeof paragraph !== "string") throw new InvalidInputError("paragraph must be text.");
  if (!isRecord(scope)) throw new InvalidInputError("scope must be a Search scope.");
  return {
    requestId,
    mindId: parseMindId(input.mindId),
    ...(typeof input.blockId === "string" && { blockId: input.blockId }),
    paragraph,
    scope: {
      folderIds: parseIds(scope.folderIds, "scope.folderIds"),
      tagIds: parseIds(scope.tagIds, "scope.tagIds"),
      documentIds: parseIds(scope.documentIds, "scope.documentIds"),
    },
  };
}
