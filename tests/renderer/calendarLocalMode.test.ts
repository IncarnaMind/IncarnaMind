import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { CalendarAccount, CalendarsState } from "../../src/core/api";
import { TranslatableError } from "../../src/core/errors";
import { translate } from "../../src/shared/i18n";

const connectCalendar = vi.fn<() => Promise<CalendarAccount | null>>();
const disconnectCalendar = vi.fn<() => Promise<CalendarsState>>();

const googleAccount: CalendarAccount = {
  id: "google-1",
  service: "google",
  name: "me@example.com",
  calendars: [],
  syncedAt: null,
  problem: null,
  consentServiceId: "google-calendar",
};

let stores: typeof import("../../src/renderer/src/calendars") &
  typeof import("../../src/renderer/src/notices") &
  typeof import("../../src/renderer/src/store") &
  typeof import("../../src/renderer/src/undo");

beforeAll(async () => {
  const bridge = new Proxy(
    {
      connectCalendar,
      disconnectCalendar,
      getCalendars: async (): Promise<CalendarsState> => ({
        services: ["google"],
        accounts: [],
        signingIn: null,
      }),
    },
    {
      get: (target, key) => Reflect.get(target, key) ?? (() => () => undefined),
    },
  );
  vi.stubGlobal("window", { incarnamind: bridge, incarnamindFiles: bridge });
  stores = {
    ...(await import("../../src/renderer/src/calendars")),
    ...(await import("../../src/renderer/src/notices")),
    ...(await import("../../src/renderer/src/store")),
    ...(await import("../../src/renderer/src/undo")),
  };
});

beforeEach(() => {
  connectCalendar.mockReset();
  disconnectCalendar.mockReset();
  stores.useCalendars.setState({ calendars: null, problems: {} });
  stores.useNotices.setState({ errors: [], confirmation: null });
  stores.useAppStore.setState({ settingsOpen: false, settingsPage: "general" });
  stores.useUndo.setState({ done: [], undone: [], line: null, places: [] });
});

test("Connect again under local-only mode shows the problem at the line without logging an uncaught notice", async () => {
  disconnectCalendar.mockResolvedValueOnce({
    services: ["google"],
    accounts: [],
    signingIn: null,
  });
  await stores.useCalendars.getState().disconnect(googleAccount);

  const action = stores.useUndo.getState().line?.told?.action;
  expect(action?.testId).toBe("calendar-connect-again");

  connectCalendar.mockRejectedValueOnce(
    new TranslatableError({
      key: "error.calendar.localMode",
      values: { service: "Google Calendar" },
    }),
  );

  action?.run();
  await vi.waitFor(() => {
    expect(stores.useCalendars.getState().problems.google).toBeDefined();
  });

  // Never raised as a global error notice (which errorLog records as window.uncaught).
  expect(stores.useNotices.getState().errors).toHaveLength(0);

  // Shown right where Connect again sat, and re-translates on language change.
  const line = stores.useUndo.getState().line;
  expect(line?.told?.action).toBeUndefined();
  const lineEn = line?.told?.says(
    (key, params) => translate("en", key, params),
    (s) => s,
  );
  const lineZh = line?.told?.says(
    (key, params) => translate("zh-CN", key, params),
    (s) => s,
  );
  expect(lineEn).toContain("Google Calendar");
  expect(lineEn).toContain("Keep everything on this computer");
  expect(lineZh).toContain("所有内容都留在这台电脑上");

  // Stored calendar problem also translates on render rather than keeping the old language.
  const problem = stores.useCalendars.getState().problems.google;
  expect(typeof problem).toBe("function");
  if (typeof problem !== "function") return;
  expect(problem((key, params) => translate("en", key, params))).toContain(
    "Keep everything on this computer",
  );
  expect(problem((key, params) => translate("zh-CN", key, params))).toContain(
    "所有内容都留在这台电脑上",
  );
});
