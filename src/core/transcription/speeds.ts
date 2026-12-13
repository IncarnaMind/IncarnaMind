import { isRecord } from "../../shared/record";
import type { SettingsStore } from "../settings";

/** The device value holding the speed probe: decoding time over audio time, by model id. */
const TRANSCRIPTION_SPEED = "transcriptionSpeed";

/** How fast each speech model decoded on this device, read from and kept in one device value. */
export function transcriptionSpeeds(settings: SettingsStore) {
  const read = (): Record<string, number> => {
    const value = settings.readDeviceValue(TRANSCRIPTION_SPEED);
    return isRecord(value) ? (value as Record<string, number>) : {};
  };
  return {
    read,
    record: (modelId: string, ratio: number) =>
      settings.writeDeviceValue(TRANSCRIPTION_SPEED, { ...read(), [modelId]: ratio }),
  };
}
