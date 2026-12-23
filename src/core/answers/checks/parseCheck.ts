/** What `checkSentences` is given, read. */
import {
  type ChatModelChoice,
  type ClaimCheckAction,
  type ClaimPartSpan,
  claimCheckActions,
  type TextPlace,
  type TextStretch,
} from "../../api";
import { parseModel, parsePlace } from "../../edits";
import { InvalidInputError, isRecord } from "../../errors";
import { parseMindId } from "../../minds";

export interface ParsedCheck {
  requestId: string;
  mindId: string;
  from: TextPlace;
  to: TextPlace;
  more: TextStretch[];
  action: ClaimCheckAction;
  allDocuments: boolean;
  model: ChatModelChoice | null;
  part?: { id: string; span: ClaimPartSpan };
}

function parsePart(value: unknown): ParsedCheck["part"] {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    !isRecord(value.span) ||
    !Number.isInteger(value.span.start) ||
    !Number.isInteger(value.span.end) ||
    typeof value.span.start !== "number" ||
    typeof value.span.end !== "number" ||
    value.span.start < 0 ||
    value.span.end <= value.span.start
  )
    throw new InvalidInputError({ key: "error.check.partChanged" });
  return { id: value.id, span: { start: value.span.start, end: value.span.end } };
}

function parseStretches(value: unknown): TextStretch[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map((each: unknown) => {
    const stretch = isRecord(each) ? each : {};
    return {
      from: parsePlace(stretch.from, "more's from"),
      to: parsePlace(stretch.to, "more's to"),
    };
  });
}

export function parseCheck(input: unknown): ParsedCheck {
  if (!isRecord(input)) throw new InvalidInputError("checkSentences expects an object.");
  const { requestId, action } = input;
  if (typeof requestId !== "string" || requestId === "") {
    throw new InvalidInputError("A check needs a request id.");
  }
  const known = claimCheckActions.find((each) => each === action);
  if (!known) throw new InvalidInputError(`Unknown check "${String(action)}".`);
  const part = parsePart(input.part);
  if (part && known === "contradiction-watch") {
    throw new InvalidInputError({ key: "error.check.partChanged" });
  }
  return {
    requestId,
    mindId: parseMindId(input.mindId),
    from: parsePlace(input.from, "from"),
    to: parsePlace(input.to, "to"),
    more: parseStretches(input.more),
    action: known,
    allDocuments: input.allDocuments === true,
    model: parseModel(input.model),
    ...(part && { part }),
  };
}
