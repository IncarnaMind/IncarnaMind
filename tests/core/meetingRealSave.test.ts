import type { Page } from "@playwright/test";
import { expect, it, vi } from "vitest";
import { waitForMeetingSaved } from "../../e2e/stress/meetings/harness";

it("accepts a saved Transcript while its speakers are still being separated", async () => {
  const meeting = {
    id: "meeting",
    status: "stopped",
    transcript: { state: "saved", separating: true },
  };
  const window = { evaluate: vi.fn().mockResolvedValue(meeting) } as unknown as Page;
  await expect(
    waitForMeetingSaved(window, "meeting", 50, { waitForSpeakers: false }),
  ).resolves.toEqual(meeting);
});

it("waits for the speaker pass by default", async () => {
  const separating = {
    id: "meeting",
    status: "stopped",
    transcript: { state: "saved", separating: true },
  };
  const finished = { ...separating, transcript: { state: "saved", separating: false } };
  const window = {
    evaluate: vi.fn().mockResolvedValueOnce(separating).mockResolvedValueOnce(finished),
  } as unknown as Page;
  await expect(waitForMeetingSaved(window, "meeting", 2000)).resolves.toEqual(finished);
});
