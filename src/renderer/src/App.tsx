import { type ComponentType, lazy, Suspense, useEffect, useRef, useState } from "react";
import { showAppearance } from "./appearance";
import { AppShell } from "./components/AppShell";
import { FocusAfterSetup } from "./components/firstRun/FocusAfterSetup";
import { ProblemMark } from "./components/ProblemLine";
import { watchDraggedObjects } from "./dragWatch";
import { registerWorkspacePreloader } from "./firstRunReady";
import { useLanguage, useT } from "./i18n";
import { setMotionPreference } from "./motion";
import { useAppStore } from "./store";
import {
  loadInteractiveServices,
  loadWorkspace,
  preloadWorkspace,
  workspaceLoadedNow,
} from "./workspaceLoader";

const SetupPage = lazy(async () => {
  const [, setupPage] = await Promise.all([
    loadInteractiveServices(),
    import("./components/firstRun/SetupPage"),
  ]);
  return { default: setupPage.SetupPage };
});
registerWorkspacePreloader(preloadWorkspace);
const Workspace = lazy(loadWorkspace);

export function App() {
  const status = useAppStore((state) => state.status);
  const setup = useAppStore((state) => state.setup);
  const load = useAppStore((state) => state.load);
  const language = useLanguage();
  const t = useT();

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  // How the window moves: the User's choice, kept on this device, once the settings have loaded.
  const motion = useAppStore((state) => state.settings?.device.motion ?? "system");
  useEffect(() => setMotionPreference(motion), [motion]);
  const appearance = useAppStore((state) => state.settings?.device.appearance ?? "system");
  useEffect(() => showAppearance(appearance), [appearance]);
  useEffect(
    () =>
      watchDraggedObjects(
        () => useAppStore.getState(),
        (listener) => useAppStore.subscribe(listener),
      ),
    [],
  );

  const [afterSetup, setAfterSetup] = useState(false);
  const workspaceComponent = useRef<ComponentType | null>(null);
  useEffect(() => {
    if (setup) setAfterSetup(true);
    if (setup?.from === "work") void preloadWorkspace().catch(() => undefined);
  }, [setup]);

  // The frame shows at once; the data fills it in as it arrives.
  if (status.kind === "loading") return <AppShell />;
  if (setup?.from === "work") {
    return (
      <Suspense fallback={<AppShell />}>
        <SetupPage
          workOrder={setup.workOrder}
          picksSent={setup.picksSent}
          initialStep={setup.step}
          initialWork={setup.work}
        />
      </Suspense>
    );
  }
  if (status.kind === "failed") {
    return (
      <p role="alert" className="p-6 text-ui text-ink">
        <ProblemMark />
        {t("error.load", { message: status.message })}
      </p>
    );
  }
  if (workspaceComponent.current === null) {
    workspaceComponent.current = workspaceLoadedNow() ?? Workspace;
  }
  const ActiveWorkspace = workspaceComponent.current;
  return (
    <Suspense fallback={<AppShell />}>
      <ActiveWorkspace />
      {afterSetup && <FocusAfterSetup />}
    </Suspense>
  );
}
