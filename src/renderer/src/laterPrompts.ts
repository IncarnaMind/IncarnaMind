import { useOwnMinds } from "./home";
import { useAppStore } from "./store";

export function useLaterPromptsAllowed(): boolean {
  const secondNote = useOwnMinds().length >= 2;
  const exported = useAppStore((state) => state.settings?.device.gettingStarted.exported === true);
  return secondNote || exported;
}
