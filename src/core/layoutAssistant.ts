import {
  type AssistantCorner,
  type AssistantDock,
  type AssistantFloat,
  type AssistantPlace,
  DEFAULT_ASSISTANT,
} from "./api";
import { InvalidInputError, isRecord } from "./errors";

/* The assistant's place in a window's layout, as the renderer sends it and as a layout saved it. */

export const optionalBoolean = (value: unknown, name: string): boolean | undefined => {
  if (value === undefined || typeof value === "boolean") return value;
  throw new InvalidInputError(`"${name}" is true or false.`);
};

const DOCKS: readonly AssistantDock[] = ["right", "left", "bottom", "float"];
const CORNERS: readonly AssistantCorner[] = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
];
/** Larger than any screen: it bounds what a saved layout can hold. The window fits the rest. */
const MAX_PX = 10_000;

/** A size or distance in CSS pixels, whole; null if it isn't one. */
export function readPx(value: unknown, { min }: { min: number }): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > MAX_PX) {
    return null;
  }
  return Math.round(value);
}

function readFloat(value: unknown): AssistantFloat | null {
  if (!isRecord(value) || !CORNERS.includes(value.corner as AssistantCorner)) return null;
  const width = readPx(value.width, { min: 1 });
  const height = readPx(value.height, { min: 1 });
  const x = readPx(value.x, { min: 0 });
  const y = readPx(value.y, { min: 0 });
  if (width === null || height === null || x === null || y === null) return null;
  return { width, height, corner: value.corner as AssistantCorner, x, y };
}

/** The assistant's place as the renderer sent it: only what it changes, each part checked. */
export function parseAssistantPlace(value: unknown): Partial<AssistantPlace> {
  if (!isRecord(value)) throw new InvalidInputError("The assistant's place is an object.");
  const place: Partial<AssistantPlace> = {};
  if (value.dock !== undefined) {
    if (!DOCKS.includes(value.dock as AssistantDock)) {
      throw new InvalidInputError("The assistant docks right, left or at the bottom, or floats.");
    }
    place.dock = value.dock as AssistantDock;
  }
  const folded = optionalBoolean(value.folded, "folded");
  if (folded !== undefined) place.folded = folded;
  const heightChosen = optionalBoolean(value.heightChosen, "heightChosen");
  if (heightChosen !== undefined) place.heightChosen = heightChosen;
  if (value.foldedBy !== undefined) {
    if (value.foldedBy !== null && value.foldedBy !== "user" && value.foldedBy !== "agent") {
      throw new InvalidInputError({ key: "error.layout.foldedBy" });
    }
    place.foldedBy = value.foldedBy;
  }
  for (const key of ["width", "height"] as const) {
    if (value[key] === undefined) continue;
    const px = readPx(value[key], { min: 1 });
    if (px === null) throw new InvalidInputError(`The assistant's ${key} is a size in pixels.`);
    place[key] = px;
  }
  if (value.float !== undefined) {
    const float = readFloat(value.float);
    if (!float)
      throw new InvalidInputError("A floating assistant has a size, a corner and a place.");
    place.float = float;
  }
  return place;
}

/** The assistant's place as any version saved it: what this one can't read is the default. */
export function readSavedAssistant(value: unknown): AssistantPlace {
  if (!isRecord(value)) return structuredClone(DEFAULT_ASSISTANT);
  return {
    dock: DOCKS.includes(value.dock as AssistantDock)
      ? (value.dock as AssistantDock)
      : DEFAULT_ASSISTANT.dock,
    folded: value.folded === true,
    ...((value.foldedBy === "user" || value.foldedBy === "agent") && { foldedBy: value.foldedBy }),
    width: readPx(value.width, { min: 1 }) ?? DEFAULT_ASSISTANT.width,
    height: readPx(value.height, { min: 1 }) ?? DEFAULT_ASSISTANT.height,
    ...(value.heightChosen === true && { heightChosen: true }),
    float: readFloat(value.float) ?? { ...DEFAULT_ASSISTANT.float },
  };
}
