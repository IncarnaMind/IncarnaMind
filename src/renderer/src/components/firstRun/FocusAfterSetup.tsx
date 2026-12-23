import { useEffect } from "react";
import { currentTabOf } from "../../layoutSlice";
import { useAppStore } from "../../store";
import { focusTab } from "../../tabFocus";

/** Drawn with the workspace that takes the setup's place: the focus the setup had goes to the tab in front. */
export function FocusAfterSetup() {
  useEffect(() => {
    focusTab(currentTabOf(useAppStore.getState().layout)?.id, { onlyIfLost: true });
  }, []);
  return null;
}
