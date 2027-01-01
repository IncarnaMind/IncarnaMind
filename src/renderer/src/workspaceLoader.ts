import type { ComponentType } from "react";

let interactiveServices: Promise<void> | null = null;
let loadedWorkspace: ComponentType | null = null;
let workspaceLoad: Promise<{ default: ComponentType }> | null = null;

export function loadInteractiveServices(): Promise<void> {
  if (!interactiveServices) {
    const loads: Promise<unknown>[] = [import("./commands/app")];
    if (new URLSearchParams(window.location.search).has("testHooks")) {
      loads.push(import("./viewerControls").then((module) => module.installTestHooks()));
    }
    interactiveServices = Promise.all(loads)
      .then(() => undefined)
      .catch((error) => {
        interactiveServices = null;
        throw error;
      });
  }
  return interactiveServices;
}

export function loadWorkspace(): Promise<{ default: ComponentType }> {
  if (loadedWorkspace) return Promise.resolve({ default: loadedWorkspace });
  workspaceLoad ??= Promise.all([
    loadInteractiveServices(),
    import("./windowMemory").then((module) => module.installWindowMemory()),
    import("./notesInUse").then((module) => module.installNotesInUse()),
    import("./writtenChecks").then((module) => module.installWrittenChecks()),
    import("./Workspace"),
  ])
    .then(([, , , , workspace]) => {
      loadedWorkspace = workspace.Workspace;
      return { default: workspace.Workspace };
    })
    .catch((error) => {
      workspaceLoad = null;
      throw error;
    });
  return workspaceLoad;
}

/** Loads the main workspace bundle ahead of time so closing setup never drops into Suspense (#1741). */
export function preloadWorkspace(): Promise<void> {
  return loadWorkspace().then(() => undefined);
}

/** The Workspace component once already loaded, so App can mount it without a Suspense frame. */
export function workspaceLoadedNow(): ComponentType | null {
  return loadedWorkspace;
}
