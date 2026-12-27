import type { ChooseRecordCiteSourceInput } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";

export function chooseInput(value: unknown): ChooseRecordCiteSourceInput {
  if (!isRecord(value)) throw new InvalidInputError({ key: "error.recordCite.choiceInvalid" });
  const { mindId, checkId, raw, documentId, from, to } = value;
  if (
    typeof mindId !== "string" ||
    !mindId ||
    typeof checkId !== "string" ||
    !checkId ||
    typeof raw !== "string" ||
    !raw ||
    typeof documentId !== "string" ||
    !documentId
  )
    throw new InvalidInputError({ key: "error.recordCite.choiceInvalid" });
  if (
    (from !== undefined && (typeof from !== "number" || !Number.isInteger(from) || from < 0)) ||
    (to !== undefined && (typeof to !== "number" || !Number.isInteger(to) || to < 0))
  )
    throw new InvalidInputError({ key: "error.recordCite.spanInvalid" });
  return {
    mindId,
    checkId,
    raw,
    documentId,
    from: from as number | undefined,
    to: to as number | undefined,
  };
}
