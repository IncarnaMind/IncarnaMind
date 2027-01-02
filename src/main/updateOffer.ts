/**
 * The update's card at the foot of the sidebar (#1042), in every window: what the updater offers,
 * held back while a Meeting records, an Answer is written or a request runs in a Note's
 * conversation, and shown once all of them have ended.
 */
import { type BrowserWindow, type IpcMainEvent, ipcMain, powerMonitor } from "electron";
import type { Core } from "../core";
import { FILES_CHANNELS, type UpdateOffer } from "../shared/bridge";
import type { FileLogger } from "./log";
import { systemBrowser } from "./platform";
import { RELEASES_PAGE } from "./startupError";
import type { startAutoUpdates, UpdateSource } from "./updater";

type UpdateChecks = ReturnType<typeof startAutoUpdates>;

type BusySource = Pick<Core, "on">;

export function createUpdateOffers(core: BusySource, send: (offer: UpdateOffer | null) => void) {
  let offer: UpdateOffer | null = null;
  let meetingBusy = false;
  const answers = new Set<string>();
  const turns = new Set<string>();
  const checks = new Set<string>();
  const ownChecks = new Set<string>();
  let sent: UpdateOffer | null = null;

  const shown = (): UpdateOffer | null =>
    meetingBusy || answers.size > 0 || turns.size > 0 || checks.size > 0 || ownChecks.size > 0
      ? null
      : offer;
  const tell = () => {
    const now = shown();
    if (now?.kind === sent?.kind && now?.version === sent?.version) return;
    sent = now;
    send(now);
  };

  core.on("meetings.changed", (meetings) => {
    meetingBusy = meetings.some(
      (meeting) =>
        meeting.status === "recording" ||
        meeting.fill?.state === "filling" ||
        (meeting.fill?.state === "waiting" &&
          meeting.transcript?.state !== "failed" &&
          meeting.transcript?.state !== "empty"),
    );
    tell();
  });
  core.on("answer.started", ({ answerId }) => {
    answers.add(answerId);
    tell();
  });
  const answerEnded = ({ answerId }: { answerId: string }) => {
    answers.delete(answerId);
    tell();
  };
  core.on("answer.finished", answerEnded);
  core.on("answer.failed", answerEnded);
  core.on("agents.noteTurn", ({ turnId, state }) => {
    if (state === "working") turns.add(turnId);
    else turns.delete(turnId);
    tell();
  });
  core.on("check.running", ({ requestId, running }) => {
    if (running) checks.add(requestId);
    else checks.delete(requestId);
    tell();
  });
  const ownCheckKey = (mindId: string, pairingId: string) => `${mindId}\0${pairingId}`;
  core.on("agents.ownCheckStarted", ({ mindId, pairing }) => {
    ownChecks.add(ownCheckKey(mindId, pairing.id));
    tell();
  });
  core.on("agents.ownCheck", ({ mindId, pairingId }) => {
    ownChecks.delete(ownCheckKey(mindId, pairingId));
    tell();
  });

  return {
    /** What the updater offers now; null takes it back. */
    set(next: UpdateOffer | null) {
      offer = next;
      tell();
    },
    shown,
  };
}

/** The card's state for every window, and its Restart and Download. */
export function serveUpdateOffers(options: {
  core: BusySource;
  appWindows: () => BrowserWindow[];
  trusted: (event: IpcMainEvent) => boolean;
  log: Pick<FileLogger, "exception">;
}) {
  let checks: UpdateChecks = null;
  const offers = createUpdateOffers(options.core, (offer) => {
    for (const window of options.appWindows()) {
      if (!window.isDestroyed()) window.webContents.send(FILES_CHANNELS.updateOffer, offer);
    }
  });
  ipcMain.on(FILES_CHANNELS.updateOfferWanted, (event) => {
    if (options.trusted(event)) event.sender.send(FILES_CHANNELS.updateOffer, offers.shown());
  });
  ipcMain.on(FILES_CHANNELS.updateRestart, (event, version: unknown) => {
    if (!options.trusted(event)) return;
    const shown = offers.shown();
    if (shown?.kind !== "ready" || shown.version !== version) {
      // A card left from before a newer version was ready: show the newer one instead.
      event.sender.send(FILES_CHANNELS.updateOffer, shown);
      return;
    }
    checks
      ?.restart(shown.version)
      .catch((error: unknown) => options.log.exception("app.updateRestartFailed", error));
  });
  ipcMain.on(FILES_CHANNELS.updateDownload, (event) => {
    const offer = offers.shown();
    if (!options.trusted(event) || offer?.kind !== "download") return;
    systemBrowser
      .open(`${RELEASES_PAGE}/tag/v${offer.version}`)
      .catch((error: unknown) => options.log.exception("app.updatePageFailed", error));
  });
  return {
    set: offers.set,
    /** The card's Restart goes to these checks; a wake, or checks turned on, asks for one when due. */
    follow(updates: UpdateChecks) {
      checks = updates;
      if (!updates) return;
      powerMonitor.on("resume", () => updates.due());
      options.core.on("privacy.changed", ({ automaticUpdateChecks }) => {
        if (automaticUpdateChecks) updates.due();
      });
    },
  };
}

/** A test build's stubbed updater (`./testUpdater`), when the smoke test names a release. */
export async function testUpdateSetup(
  dataDir: string,
): Promise<{ source: UpdateSource } | undefined> {
  const spec = import.meta.env.MODE === "test" ? process.env.INCARNAMIND_TEST_UPDATE : undefined;
  if (!spec) return undefined;
  const { testUpdateSource } = await import("./testUpdater");
  return { source: testUpdateSource(spec, dataDir) };
}
