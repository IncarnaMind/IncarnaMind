import { useEffect } from "react";
import { mindName } from "../../shared/naming";
import { useCanvases } from "./canvases";
import { files } from "./core";
import { currentMindIdOf, currentTabOf } from "./layoutSlice";
import { useAppStore } from "./store";

export function useExportMenu(): void {
  const layout = useAppStore((state) => state.layout);
  const minds = useAppStore((state) => state.minds);
  const canvases = useCanvases((state) => state.canvases);
  const frontItem = currentTabOf(layout)?.item;
  let name: string | null = null;
  if (frontItem?.kind === "canvas") {
    const canvas = canvases.find((each) => each.id === frontItem.canvasId);
    name = canvas?.title ?? null;
  } else {
    const id = currentMindIdOf(layout);
    const mind = minds.find((each) => each.id === id);
    name = mind ? mindName(mind) : null;
  }
  useEffect(() => files.setExportMenu(name), [name]);
}

export function useExamplesMenu(): void {
  const removed = useAppStore((state) => {
    const made = [state.examples, ...state.otherExamples].some(
      (each) => each !== null && (each.mindId !== null || each.linkedFolderId !== null),
    );
    return state.examples?.available === true && !made;
  });
  useEffect(() => files.setExamplesRemoved(removed), [removed]);
}
