import { type DragEvent, useEffect } from "react";
import { create } from "zustand";
import type { Words } from "./lineNames";
import { exit, exitToward } from "./motion";
import { useNotices } from "./notices";
import { OBJECT_KINDS, type ObjectRef } from "./objects";
import type { SelectSurface } from "./selectionModel";
import { type Undoable, useUndo } from "./undo";

/**
 * The one drag-and-drop layer (docs/designs/interaction-system.md, C.5), on
 * the browser's own drag and drop: what this window drags travels as object
 * references under one type, files and links come from other apps, and each
 * place that takes a drop is a target that lights only while it would take
 * what is dragged and says what the drop would do. A drop's change goes on
 * the undo stack with its line; Move to… runs the same `drop` without a drag
 * (`runDrop`).
 */
export const OBJECTS_TYPE = "application/x-incarnamind-objects";

const OPENS_AFTER_MS = 700;

export interface Point {
  x: number;
  y: number;
}

/**
 * Before the drop, files are known only by their types; `names` comes with the
 * drop, or with a drag a test makes.
 */
export type Dragged =
  | { kind: "objects"; refs: readonly ObjectRef[] }
  | { kind: "files"; types: readonly string[]; names: readonly string[] | null }
  | { kind: "links" };

/** `from`: the list whose selection was dragged. */
export type Dropped =
  | { kind: "objects"; refs: readonly ObjectRef[]; from?: SelectSurface | undefined }
  | { kind: "files"; files: File[]; folders: File[] }
  | { kind: "links"; data: DataTransfer };

export interface DropEffect<Place = unknown> {
  kind: "move" | "add" | "attach" | "import";
  /** What the drop would do, beside the pointer: "Move to Finance". */
  said?: Words;
  /** Where in the target it would land, for a target that marks it. */
  place?: Place;
}

type DropResult = Undoable | null | undefined;

export interface DropTarget<Place = unknown> {
  accepts(dragged: Dragged, at: Point): DropEffect<Place> | null;
  /**
   * Why it takes none of what is dragged, beside the pointer, for a drop it would otherwise
   * seem to take: a Folder into itself, for instance. Null while it is over no such drop.
   */
  refuses?(dragged: Dragged, at: Point): Words | null;
  drop(dropped: Dropped, effect: DropEffect<Place>): DropResult | Promise<DropResult>;
}

/** Why the target under the pointer takes none of the drop. */
export interface Refusal {
  key: string;
  said: Words;
}

export interface ObjectDrag {
  refs: readonly ObjectRef[];
  name: string;
  from?: SelectSurface;
}

interface DragState {
  over: { key: string; effect: DropEffect } | null;
  /** The pointer, while over a target that says what its drop would do, or why it won't. */
  at: Point | null;
  /** What this window drags, set once the drag is under way. */
  source: ObjectDrag | null;
  /** Why the target under the pointer takes none of what is dragged. */
  refusal: Refusal | null;
}

export const useDragState = create<DragState>()(() => ({
  over: null,
  at: null,
  source: null,
  refusal: null,
}));

// A drag's data can only be read on the drop, so what is dragged is kept here for the targets it passes over.
let dragging: ObjectDrag | null = null;
// Its picture as lifted, on the page under the pointer: the layer draws this one itself, so a drop
// nothing takes clears it at the release instead of the system's drag image, which on macOS stays
// where it was let go until the pointer next moves (#1513).
let lifted: HTMLElement | null = null;
// Where the pointer last was over the window, so the picture can be let go there.
let pointerAt: Point | null = null;
let holding: { key: string; timer: ReturnType<typeof setTimeout> } | null = null;

const stopHolding = () => {
  if (holding) clearTimeout(holding.timer);
  holding = null;
};

function clear(): void {
  stopHolding();
  useDragState.setState({ over: null, at: null, refusal: null });
}

export function endDrag(): void {
  // A drop nothing took, or a drag ended some other way, fades its picture where it is.
  if (lifted) letGo(pointerAt);
  clear();
  dragging = null;
  pointerAt = null;
  useDragState.setState({ source: null });
}

let listening = false;
// A drag that ends anywhere (dropped elsewhere, or Esc) leaves no target lit and nothing held.
function listenForEnd(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("dragover", takeAnywhere);
  window.addEventListener("dragover", followPointer);
  window.addEventListener("dragenter", followPointer);
  window.addEventListener("drop", dropAnywhere);
  window.addEventListener("dragend", endDrag);
  // A drag released over another window can blur this one without firing dragend on all platforms (#3937).
  window.addEventListener("blur", () => {
    if (dragging !== null || lifted !== null) endDrag();
    else clear();
  });
  // A drag from another app that is cancelled, or leaves the window, gets no dragend here.
  window.addEventListener("dragleave", (event) => {
    if (event.relatedTarget === null) endDrag();
  });
}

const afterFrame = (run: () => void) =>
  typeof requestAnimationFrame === "undefined" ? setTimeout(run) : requestAnimationFrame(run);

const PICTURE_OFFSET = { x: 12, y: 14 };

function placePicture(picture: HTMLElement, at: Point): void {
  picture.style.left = `${at.x - PICTURE_OFFSET.x}px`;
  picture.style.top = `${at.y - PICTURE_OFFSET.y}px`;
}

// The picture follows the pointer itself: the system's image would move without the page hearing
// about it, and stay where a drop nothing takes is let go (#1513).
function followPointer(event: globalThis.DragEvent): void {
  if (!lifted || dragging === null) return;
  pointerAt = pointOf(event);
  placePicture(lifted, pointerAt);
}

function setPicture(event: DragEvent<HTMLElement>, name: string, count: number): void {
  const picture = pictureOf(event.currentTarget, name, count);
  lifted = picture;
  document.body.append(picture);
  pointerAt = pointOf(event);
  placePicture(picture, pointerAt);
  hideBrowserPicture(event);
}

// A 1×1 transparent image, so the browser's own picture is never the one shown. It must be on the
// page for the browser to copy it, so it sits in the corner for the frame it is taken.
function hideBrowserPicture(event: DragEvent<HTMLElement>): void {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  Object.assign(canvas.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "1px",
    height: "1px",
    pointerEvents: "none",
  });
  document.body.append(canvas);
  event.dataTransfer.setDragImage(canvas, 0, 0);
  afterFrame(() => canvas.remove());
}

function pictureOf(source: Element, name: string, count: number): HTMLElement {
  const picture = document.createElement("div");
  picture.dataset.testid = "drag-picture";
  picture.setAttribute("aria-hidden", "true");
  picture.className =
    "pointer-events-none fixed z-[80] flex h-7 max-w-64 items-center gap-2 rounded-md bg-sheet px-2.5 text-ui text-ink shadow-popover";
  const icon = source.querySelector("svg")?.cloneNode(true);
  if (icon instanceof SVGElement) {
    icon.setAttribute("class", "size-4 shrink-0 text-ink-meta");
    picture.append(icon);
  }
  const label = document.createElement("span");
  label.className = "min-w-0 truncate";
  label.textContent = name;
  picture.append(label);
  if (count > 1) {
    const badge = document.createElement("span");
    badge.dataset.testid = "drag-count";
    badge.className =
      "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1.5 text-small text-on-primary";
    badge.textContent = String(count);
    picture.append(badge);
  }
  return picture;
}

/**
 * Makes an element a source of a drag. `drag` says what it carries when the
 * drag starts (the row, or every row selected with it); null keeps it still.
 */
export function useDragSource(drag: () => ObjectDrag | null) {
  return {
    draggable: true,
    onDragStart(event: DragEvent<HTMLElement>) {
      const what = drag();
      if (!what || what.refs.length === 0) {
        event.preventDefault();
        return;
      }
      listenForEnd();
      dragging = what;
      event.dataTransfer.setData(OBJECTS_TYPE, JSON.stringify(what.refs));
      event.dataTransfer.effectAllowed = what.refs.some((ref) => ref.kind === "tab")
        ? "move"
        : "all";
      setPicture(event, what.name, what.refs.length);
      // Not while the drag starts: a page that changes then makes the browser give the drag up.
      afterFrame(() => {
        if (dragging === what) useDragState.setState({ source: what });
      });
    },
  } as const;
}

/** Whether `ref` is one of what this window drags: its row reads as lifted, quieter than the rest. */
export function useDraggedRef(ref: ObjectRef): boolean {
  return useDragState((state) =>
    state.source === null
      ? false
      : state.source.refs.some((each) => each.kind === ref.kind && each.id === ref.id),
  );
}

type DragData = Pick<DataTransfer, "types"> & Partial<Pick<DataTransfer, "items" | "files">>;

export function draggedIn(data: DragData): Dragged | null {
  const { types } = data;
  if (types.includes(OBJECTS_TYPE))
    return dragging ? { kind: "objects", refs: dragging.refs } : null;
  if (types.includes("Files")) {
    const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
    const names = Array.from(data.files ?? [], (file) => file.name);
    return {
      kind: "files",
      types: items.map((item) => item.type),
      names: names.length > 0 ? names : null,
    };
  }
  if (types.includes("text/uri-list")) return { kind: "links" };
  return null;
}

const KINDS: readonly string[] = OBJECT_KINDS;

function refsIn(text: string): ObjectRef[] {
  try {
    const value = JSON.parse(text) as unknown;
    if (!Array.isArray(value)) return [];
    return value.flatMap((each: unknown) => {
      if (typeof each !== "object" || each === null) return [];
      const { kind, id } = each as Record<string, unknown>;
      return typeof kind === "string" && KINDS.includes(kind) && typeof id === "string"
        ? [{ kind: kind as ObjectRef["kind"], id }]
        : [];
    });
  } catch {
    return [];
  }
}

function droppedIn(data: DataTransfer): Dropped | null {
  const { types } = data;
  if (types.includes(OBJECTS_TYPE)) {
    const refs = refsIn(data.getData(OBJECTS_TYPE));
    return refs.length > 0 ? { kind: "objects", refs, from: dragging?.from } : null;
  }
  const links = types.includes("text/uri-list");
  if (types.includes("Files") && !(links && data.files.length === 0)) {
    // Read now: the drop's items are only there while it is handled.
    const items = Array.from(data.items).filter((item) => item.kind === "file");
    const folders = items.flatMap((item) => {
      const file = item.webkitGetAsEntry()?.isDirectory ? item.getAsFile() : null;
      return file ? [file] : [];
    });
    return { kind: "files", files: Array.from(data.files), folders };
  }
  return links ? { kind: "links", data } : null;
}

const DROP_EFFECTS = { move: "move", add: "copy", attach: "link", import: "copy" } as const;

const pointOf = (event: { clientX: number; clientY: number }): Point => ({
  x: event.clientX,
  y: event.clientY,
});

function finish(result: DropResult | Promise<DropResult>): Promise<void> {
  return Promise.resolve(result).then(
    (change) => {
      if (change) useUndo.getState().push(change);
    },
    (error: unknown) => useNotices.getState().showError(error),
  );
}

/** Runs a target's drop without a drag, as Move to… does: nothing if it would refuse them. */
export function runDrop(target: DropTarget, refs: readonly ObjectRef[]): Promise<void> {
  const effect = target.accepts({ kind: "objects", refs }, { x: 0, y: 0 });
  if (!effect) return Promise.resolve();
  return finish(target.drop({ kind: "objects", refs }, effect));
}

const samePlace = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let cancelWatch: (() => void) | null = null;

/**
 * A drag the browser cancels (Esc, or let go over another app) sends this page
 * no dragleave, dragend or drop: the first pointer move after it is the sign.
 * Armed while a target is over, and gone once it fires.
 */
function watchForCancel(): void {
  if (cancelWatch || typeof window === "undefined") return;
  cancelWatch = () => {
    cancelWatch = null;
    endDrag();
  };
  window.addEventListener("pointermove", cancelWatch, { capture: true, once: true });
}

function show(key: string, effect: DropEffect, point: Point): void {
  watchForCancel();
  const state = useDragState.getState();
  const changed = state.over?.key !== key || !samePlace(state.over.effect.place, effect.place);
  const at = effect.said ? point : null;
  if (!changed && at === null && state.at === null && state.refusal === null) return;
  if (changed) stopHolding();
  useDragState.setState({ ...(changed && { over: { key, effect } }), at, refusal: null });
}

/** Why the target under the pointer takes none of what is dragged, in place of what its drop would do. */
function sayWhy(key: string, said: Words, point: Point): void {
  watchForCancel();
  const state = useDragState.getState();
  if (state.refusal?.key === key && state.refusal.said === said) {
    if (state.at?.x !== point.x || state.at?.y !== point.y) useDragState.setState({ at: point });
    return;
  }
  stopHolding();
  useDragState.setState({ over: null, refusal: { key, said }, at: point });
}

function letGo(at: Point | null, into?: Element): void {
  const picture = lifted;
  lifted = null;
  if (!picture) return;
  if (at) placePicture(picture, at);
  if (into) exitToward(picture, into);
  else exit(picture, {});
  picture.remove();
}

// Read as the drag moves, not once: the tests make the page report another platform.
const onMac = () => /Mac/.test(navigator.platform);

// A drop nothing accepted would hold the system's picture on screen until the pointer next moves
// on macOS, so there this window takes its own drag wherever no target did; elsewhere a refused
// drop stays refused, which keeps the system's no-drop cursor. This layer's own picture goes at
// either way's release, whatever the system does (#1513).
const untakenOwnDrag = (event: globalThis.DragEvent) =>
  onMac() &&
  dragging !== null &&
  !event.defaultPrevented &&
  event.dataTransfer?.types.includes(OBJECTS_TYPE) === true;

function takeAnywhere(event: globalThis.DragEvent): void {
  if (!event.dataTransfer || !untakenOwnDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
}

function dropAnywhere(event: globalThis.DragEvent): void {
  if (untakenOwnDrag(event)) event.preventDefault();
  // The drop says where the button was released, past the last move over the window.
  pointerAt = pointOf(event);
  endDrag();
}

export interface DropProps {
  onDragEnter(event: DragEvent): void;
  onDragOver(event: DragEvent): void;
  onDragLeave(event: DragEvent): void;
  onDrop(event: DragEvent): void;
}

/**
 * The handlers that make an element the target `key`, one lit at a time. A
 * target inside another takes the drag first. `open`, given while a target is
 * folded, opens it once a drag has rested on it a moment, or once something
 * is dropped into it.
 */
export function dropProps<Place>(
  key: string,
  target: DropTarget<Place>,
  open?: () => void,
): DropProps {
  const effectOf = (event: DragEvent) => {
    const dragged = event.defaultPrevented ? null : draggedIn(event.dataTransfer);
    return dragged ? target.accepts(dragged, pointOf(event)) : null;
  };
  const leave = () => {
    const state = useDragState.getState();
    if (state.over?.key === key || state.refusal?.key === key) clear();
  };
  const over = (event: DragEvent) => {
    listenForEnd();
    const dragged = event.defaultPrevented ? null : draggedIn(event.dataTransfer);
    if (!dragged) {
      leave();
      return;
    }
    const point = pointOf(event);
    const effect = target.accepts(dragged, point);
    if (!effect) {
      const why = target.refuses?.(dragged, point);
      if (why) sayWhy(key, why, point);
      else leave();
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = DROP_EFFECTS[effect.kind];
    show(key, effect, point);
    if (open && holding?.key !== key) {
      holding = { key, timer: setTimeout(open, OPENS_AFTER_MS) };
    }
  };
  return {
    // Chromium sends no dragover with the move that enters an element, only with the next one.
    onDragEnter: over,
    onDragOver: over,
    onDragLeave(event) {
      // Still over it: only onto one of its own children.
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      leave();
    },
    onDrop(event) {
      // Where it is let go, which the last move over it may not have said. A drop ends the drag
      // here too, taken or refused, so no light or words wait for the browser's own end (#1513).
      const effect = effectOf(event);
      clear();
      if (!effect) return;
      event.preventDefault();
      const dropped = droppedIn(event.dataTransfer);
      if (!dropped) return;
      // A target that says what its drop does is a row: the picture shrinks into it (DESIGN.md, Motion).
      if (dropped.kind === "objects" && effect.said) letGo(pointOf(event), event.currentTarget);
      void finish(target.drop(dropped, effect));
      open?.();
    },
  };
}

/** A target gone mid-drag (its Folder deleted, its section folded away) gets no dragleave to go dark. */
export function releaseTarget(key: string): void {
  if (useDragState.getState().over?.key === key) clear();
}

/** Makes an element a drop target: `over` is what its drop would do while something it takes is over it. */
export function useDropTarget<Place = undefined>(
  key: string,
  target: DropTarget<Place>,
  open?: () => void,
): { over: DropEffect<Place> | null; props: DropProps } {
  const over = useDragState((state) =>
    state.over?.key === key ? (state.over.effect as DropEffect<Place>) : null,
  );
  useEffect(() => () => releaseTarget(key), [key]);
  return { over, props: dropProps(key, target, open) };
}

/**
 * Makes a whole area, such as the window, take what no target inside took:
 * accepting the drag there stops Electron opening the file, and the drop runs
 * the area's own. The caller says when it is over, from the drag's own point.
 */
export function useDropArea(target: DropTarget) {
  const effectOf = (event: DragEvent) => {
    if (!event.dataTransfer) return null;
    const dragged = draggedIn(event.dataTransfer);
    return dragged ? target.accepts(dragged, pointOf(event)) : null;
  };
  return {
    props: {
      onDragEnter(event: DragEvent) {
        const dragged = event.dataTransfer ? draggedIn(event.dataTransfer) : null;
        if (!dragged || !target.accepts(dragged, pointOf(event))) return;
        event.preventDefault();
      },
      onDragOver(event: DragEvent) {
        const next = effectOf(event);
        if (!next) return;
        const taken = event.defaultPrevented;
        // Accepting the drop also stops Electron from opening a file in the window.
        event.preventDefault();
        if (!taken) event.dataTransfer.dropEffect = DROP_EFFECTS[next.kind];
      },
      onDrop(event: DragEvent) {
        const next = effectOf(event);
        if (!next) return;
        const taken = event.defaultPrevented;
        event.preventDefault();
        if (taken) return;
        const dropped = droppedIn(event.dataTransfer);
        if (dropped) void finish(target.drop(dropped, next));
      },
    },
  };
}
