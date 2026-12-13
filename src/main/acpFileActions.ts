/**
 * File-diff, path and location card helpers shared by `./acpAsks` (#4049).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { NoteAction } from "../core/api";
import { EDIT_TOOL_NAMES, WRITE_TOOL_NAMES } from "./acpToolNames";
import { object } from "./agentCommand";
import { type agentSteering, elsewhereOnWindows, leadsTo, type Places, placeOf } from "./ownPlaces";

type Steering = ReturnType<typeof agentSteering>;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const lines = (value: string) => (value === "" ? 0 : value.replace(/\n$/, "").split("\n").length);

const changeOf = (pairs: readonly { from: string; to: string }[]) =>
  pairs
    .map(({ from, to }) => {
      const removed = from.replace(/\n$/, "");
      const added = to.replace(/\n$/, "");
      return [
        ...(removed === "" ? [] : removed.split("\n").map((line) => `- ${line}`)),
        ...(added === "" ? [] : added.split("\n").map((line) => `+ ${line}`)),
      ].join("\n");
    })
    .join("\n…\n");

export function locationPathsOf(toolCall: Record<string, unknown>): string[] {
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations : [];
  const paths: string[] = [];
  for (const each of locations) {
    const path = text(object(each).path);
    if (path !== "" && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

export interface AcpDiffEntry {
  path: string;
  oldText: string | null;
  newText: string;
}

export function diffsOf(toolCall: Record<string, unknown>): AcpDiffEntry[] {
  const content = Array.isArray(toolCall.content) ? toolCall.content : [];
  const entries: AcpDiffEntry[] = [];
  for (const raw of content) {
    const part = object(raw);
    if (part.type !== "diff") continue;
    const path = text(part.path);
    if (path === "" || typeof part.newText !== "string") continue;
    entries.push({
      path,
      oldText: typeof part.oldText === "string" ? part.oldText : null,
      newText: part.newText,
    });
  }
  return entries;
}

export const explicitFilePathOf = (
  toolCall: Record<string, unknown>,
  input: Record<string, unknown>,
) =>
  text(input.file_path) ||
  text(input.path) ||
  text(input.Path) ||
  text(input.filePath) ||
  text(input.filepath) ||
  text(input.dir_path) ||
  text(input.target_file) ||
  text(input.targetFile) ||
  text(input.parentDir) ||
  locationPathsOf(toolCall)[0] ||
  "";

export const hasFileEditFields = (
  toolCall: Record<string, unknown>,
  input: Record<string, unknown>,
) =>
  diffsOf(toolCall).length > 0 ||
  typeof input.content === "string" ||
  typeof input.Content === "string" ||
  typeof input.old_string === "string" ||
  typeof input.oldString === "string" ||
  typeof input.new_string === "string" ||
  typeof input.newString === "string" ||
  typeof input.patchText === "string" ||
  typeof input.patch === "string" ||
  Array.isArray(input.edits);

export function fileWriteAction(
  path: string,
  content: string,
  places: Places,
  steering: Steering,
): NoteAction {
  const cwd = places.folders[0] ?? "";
  const whole = resolve(cwd, path);
  const marked = steering.mark(path, cwd);
  const real = elsewhereOnWindows(whole) ? null : leadsTo(whole);
  if (real === null) return { kind: "write", ...placeOf(path, places), content, ...marked };
  const found = existsSync(real);
  return {
    kind: found ? "change" : "write",
    ...placeOf(path, places),
    size: { kind: found ? "whole" : "new", count: lines(content) },
    content,
    ...marked,
  };
}

function singleDiffAction(diff: AcpDiffEntry, places: Places, steering: Steering): NoteAction {
  const cwd = places.folders[0] ?? "";
  if (diff.oldText === null || diff.oldText === "") {
    return fileWriteAction(diff.path, diff.newText, places, steering);
  }
  return {
    kind: "change",
    ...placeOf(diff.path, places),
    ...steering.mark(diff.path, cwd),
    size: {
      kind: "changes",
      count: Math.max(lines(diff.oldText), lines(diff.newText)),
    },
    change: changeOf([{ from: diff.oldText, to: diff.newText }]),
  };
}

function combineFileActions(actions: readonly NoteAction[]): NoteAction {
  const steers = actions.find((each) => each.steers)?.steers;
  const body = (action: NoteAction) =>
    action.change ??
    (action.content !== undefined ? action.content.replace(/\n$/, "").replace(/^/gm, "+ ") : "");
  const sizeCount = actions.reduce((sum, each) => sum + (each.size?.count ?? 0), 0);
  return {
    kind: actions.every((each) => each.kind === "write") ? "write" : "change",
    value: actions.map((each) => each.value).join("\n"),
    inFolder: actions.every((each) => each.inFolder === true),
    ...(sizeCount > 0 && { size: { kind: "changes", count: sizeCount } }),
    change: actions
      .map((each) => {
        const detail = body(each);
        return detail === "" ? each.value : `${each.value}\n${detail}`;
      })
      .join("\n…\n"),
    ...(steers && { steers }),
    ...(actions.some((each) => each.unsure) && { unsure: true }),
  };
}

export function fileToolAction(
  name: string,
  toolCall: Record<string, unknown>,
  places: Places,
  steering: Steering,
): NoteAction | null {
  const cwd = places.folders[0] ?? "";
  const locations = locationPathsOf(toolCall);
  const diffs = diffsOf(toolCall);
  if (diffs.length > 0) {
    const diffPaths = new Set(diffs.map((diff) => resolve(cwd, diff.path)));
    const extraLocations = locations.filter((loc) => !diffPaths.has(resolve(cwd, loc)));
    if (diffs.length === 1 && diffs[0] && extraLocations.length === 0) {
      return singleDiffAction(diffs[0], places, steering);
    }
    const actions: NoteAction[] = [
      ...diffs.map((diff) => singleDiffAction(diff, places, steering)),
      ...extraLocations.map(
        (loc): NoteAction => ({
          kind: "change",
          ...placeOf(loc, places),
          ...steering.mark(loc, cwd),
        }),
      ),
    ];
    return combineFileActions(actions);
  }
  const input = object(toolCall.rawInput);
  const path = explicitFilePathOf(toolCall, input);
  if (path === "") return null;
  const marked = steering.mark(path, cwd);
  const content =
    typeof input.content === "string"
      ? input.content
      : typeof input.Content === "string"
        ? input.Content
        : null;
  let primary: NoteAction;
  if (WRITE_TOOL_NAMES.has(name) || (content !== null && !EDIT_TOOL_NAMES.has(name))) {
    primary =
      content !== null
        ? fileWriteAction(path, content, places, steering)
        : { kind: "write", ...placeOf(path, places), ...marked };
  } else {
    const from =
      typeof input.old_string === "string"
        ? input.old_string
        : typeof input.oldString === "string"
          ? input.oldString
          : null;
    const to =
      typeof input.new_string === "string"
        ? input.new_string
        : typeof input.newString === "string"
          ? input.newString
          : null;
    if (from !== null || to !== null) {
      const oldVal = from ?? "";
      const newVal = to ?? "";
      primary = {
        kind: "change",
        ...placeOf(path, places),
        ...marked,
        size: { kind: "changes", count: Math.max(lines(oldVal), lines(newVal)) },
        change: changeOf([{ from: oldVal, to: newVal }]),
      };
    } else {
      primary = { kind: "change", ...placeOf(path, places), ...marked };
    }
  }
  const primaryResolved = resolve(cwd, path);
  const extraLocations = locations.filter((loc) => resolve(cwd, loc) !== primaryResolved);
  if (extraLocations.length === 0) return primary;
  return combineFileActions([
    primary,
    ...extraLocations.map(
      (loc): NoteAction => ({
        kind: "change",
        ...placeOf(loc, places),
        ...steering.mark(loc, cwd),
      }),
    ),
  ]);
}

/** Attaches file-diff details to a command action when a tool call carries both. */
export function withCommandDiff(action: NoteAction, fileAction: NoteAction | null): NoteAction {
  if (!fileAction) return action;
  const rawChange =
    fileAction.change ??
    (fileAction.content !== undefined
      ? fileAction.content.replace(/\n$/, "").replace(/^/gm, "+ ")
      : "");
  const change =
    rawChange === ""
      ? fileAction.value
      : rawChange.startsWith(fileAction.value)
        ? rawChange
        : `${fileAction.value}\n${rawChange}`;
  return {
    ...action,
    size: fileAction.size ?? { kind: "changes", count: 0 },
    change,
    ...(fileAction.inFolder !== undefined && { inFolder: fileAction.inFolder }),
    ...(!action.steers && fileAction.steers && { steers: fileAction.steers }),
    ...(fileAction.unsure && { unsure: true }),
  };
}
