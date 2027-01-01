/** What `checkItem` and the other calls of the one Check are given, read (#4170). */
import { randomUUID } from "node:crypto";
import type { ChatModelChoice, CheckItem, CheckItemInput } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";
import { parseFigureIds } from "./mindCheck";

export const parseItem = (value: unknown): CheckItem => {
  const id = (key: string) => {
    const given = isRecord(value) ? value[key] : undefined;
    if (typeof given !== "string" || given === "") {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    return given;
  };
  const kind = isRecord(value) ? value.kind : undefined;
  if (kind === "note") return { kind, mindId: id("mindId") };
  if (kind === "reply") return { kind, turnId: id("turnId") };
  if (kind === "canvas") {
    const version = isRecord(value) ? value.version : undefined;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    return { kind, canvasId: id("canvasId"), version };
  }
  if (kind === "file") {
    const hash = isRecord(value) ? value.contentHash : undefined;
    if (hash !== undefined && (typeof hash !== "string" || hash === "")) {
      throw new InvalidInputError({ key: "error.check.item" });
    }
    return { kind, documentId: id("documentId"), ...(hash !== undefined && { contentHash: hash }) };
  }
  throw new InvalidInputError({ key: "error.check.item" });
};

const optionalText = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") {
    throw new InvalidInputError({ key: "error.check.item" });
  }
  return value;
};

const parseModel = (value: unknown): ChatModelChoice | null => {
  if (value === undefined || value === null) return null;
  if (
    isRecord(value) &&
    typeof value.providerId === "string" &&
    typeof value.modelId === "string"
  ) {
    return { providerId: value.providerId, modelId: value.modelId };
  }
  throw new InvalidInputError({ key: "error.check.item" });
};

/** One press of the Check, for whoever runs it. */
export interface PressedCheck {
  requestId: string;
  allDocuments: boolean;
  model: ChatModelChoice | null;
  again: boolean;
  added: boolean;
  figureIds: string[] | null;
}

/** What `checkItem` is given. */
export function parsePress(given: unknown) {
  const input = isRecord(given) ? (given as Partial<CheckItemInput>) : {};
  const item = parseItem(input.item);
  const pairingId = optionalText(input.pairingId);
  const press: PressedCheck = {
    requestId: optionalText(input.requestId) ?? randomUUID(),
    allDocuments: input.allDocuments === true,
    model: parseModel(input.model),
    again: input.again === true,
    added: input.added === true,
    figureIds: parseFigureIds(input.figureIds),
  };
  return { item, page: input.page, pairingId, press };
}
