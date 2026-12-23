import { noModelSetUp } from "./noModelSetUp";
import { useAppStore } from "./store";

/** Not offered while no AI model is set up, as none can be added any more (#5068). */
export function offersSuggestions(): boolean {
  const { settings, chatReadiness } = useAppStore.getState();
  return settings !== null && !noModelSetUp(chatReadiness);
}

export function switchSuggestions() {
  const { settings, updateSettings } = useAppStore.getState();
  return updateSettings({ user: { suggestWhileWriting: !settings?.user.suggestWhileWriting } });
}
