import { existsSync } from "node:fs";
import { listParts, meetingFolder } from "../../../src/core/meetings/audioFiles";
import type { World } from "./world";

export interface AudioView {
  id: string;
  mindId: string;
  kept: boolean;
  keptUntilDeleted: boolean;
  expiresAt: string | null;
  parts: number;
}

export async function audioOf(world: World): Promise<AudioView[]> {
  return (await world.core.listMeetings()).map((meeting) => {
    const folder = meetingFolder(world.places.dataDir, meeting.id);
    return {
      id: meeting.id,
      mindId: meeting.mindId,
      kept: meeting.audio.kept,
      keptUntilDeleted: meeting.audio.keptUntilDeleted,
      expiresAt: meeting.audio.expiresAt,
      parts: existsSync(folder) ? listParts(folder).length : 0,
    };
  });
}
