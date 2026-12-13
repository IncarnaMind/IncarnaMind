/** What `checkItem` and the other calls of the one Check are given, read (#4170). */
import type { ChatModelChoice, CheckItem } from "../../api";
import { InvalidInputError, isRecord } from "../../errors";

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

export const optionalText = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") {
    throw new InvalidInputError({ key: "error.check.item" });
  }
  return value;
};

export const parseModel = (value: unknown): ChatModelChoice | null => {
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
