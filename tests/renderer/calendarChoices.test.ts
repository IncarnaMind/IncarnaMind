import { beforeAll, expect, test, vi } from "vitest";
import type { CalendarAccount, CalendarsState } from "../../src/core/api";

let connections = 0;
let mac: CalendarAccount | null = null;
const state = (): CalendarsState => ({
  services: ["mac"],
  accounts: mac ? [mac] : [],
  signingIn: null,
});

/** As the core does it: connecting again gives the account and its calendars new ids. */
const core = {
  getCalendars: async () => state(),
  connectCalendar: async () => {
    connections += 1;
    const calendar = (name: string) => ({
      id: `${name}-${connections}`,
      name,
      counted: true,
      group: "iCloud",
    });
    mac = {
      id: `mac-${connections}`,
      service: "mac",
      name: null,
      calendars: [calendar("Work"), calendar("Family")],
      syncedAt: null,
      problem: null,
      consentServiceId: null,
    };
    return mac;
  },
  disconnectCalendar: async () => {
    mac = null;
    return state();
  },
  setCalendarCounted: async (input: { calendarId: string; counted: boolean }) => {
    if (!mac?.calendars.some((each) => each.id === input.calendarId)) {
      throw new Error("That calendar isn’t there anymore.");
    }
    mac = {
      ...mac,
      calendars: mac.calendars.map((each) =>
        each.id === input.calendarId ? { ...each, counted: input.counted } : each,
      ),
    };
    return state();
  },
};

let stores: typeof import("../../src/renderer/src/calendars") &
  typeof import("../../src/renderer/src/undo");

beforeAll(async () => {
  const bridge = new Proxy(core, {
    get: (target, key) => Reflect.get(target, key) ?? (() => () => undefined),
  });
  vi.stubGlobal("window", { incarnamind: bridge, incarnamindFiles: bridge });
  stores = {
    ...(await import("../../src/renderer/src/calendars")),
    ...(await import("../../src/renderer/src/undo")),
  };
});

const counting = () =>
  mac?.calendars.filter((each) => each.counted).map((each) => each.name) ?? null;

test("Undo connects the Mac's calendar again with the calendars that counted, and Undo of a choice before that still works (#5175)", async () => {
  const { useCalendars, useUndo } = stores;
  await core.connectCalendar();
  await useCalendars.getState().load();
  const family = mac?.calendars[1];
  if (!family || !mac) throw new Error("No calendar.");
  await useCalendars.getState().setCounted(family, false);
  expect(counting()).toEqual(["Work"]);

  await useCalendars.getState().disconnect(mac);
  expect(counting()).toBeNull();
  await useUndo.getState().undo();
  expect(counting()).toEqual(["Work"]);

  await useCalendars.getState().load();
  await useUndo.getState().undo();
  expect(counting()).toEqual(["Work", "Family"]);
});
