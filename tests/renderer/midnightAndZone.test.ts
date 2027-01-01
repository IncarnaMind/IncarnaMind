import { afterEach, describe, expect, test, vi } from "vitest";
import { RECENTLY_DELETED_DAYS } from "../../src/core/api";
import { dayOf, timeAgo } from "../../src/renderer/src/dates";
import { daysLeft, whenDeleted } from "../../src/renderer/src/deletedItems";
import {
  dayZoneKey,
  formatDateTime,
  formatLongDay,
  formatShortDate,
  formatTime,
} from "../../src/shared/dates";
import { translate } from "../../src/shared/i18n";

const DAY = 24 * 60 * 60 * 1000;
const say =
  (language: "en" | "zh-CN") =>
  (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

describe("clock back, midnight, year end, DST, and timezone changes in renderer date helpers", () => {
  const savedTz = process.env.TZ;
  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
    vi.restoreAllMocks();
  });

  test("daysLeft never exceeds RECENTLY_DELETED_DAYS when the clock is set back by a day", () => {
    const deletedAt = "2026-10-12T12:00:00.000Z";
    const backOneDay = new Date("2026-10-11T12:00:00.000Z");
    expect(daysLeft({ deletedAt }, backOneDay)).toBe(RECENTLY_DELETED_DAYS);
  });

  test("midnight across year end (31 December to 1 January) updates every relative label in English and Chinese", () => {
    process.env.TZ = "UTC";
    const beforeMidnight = new Date("2026-12-31T23:55:00Z");
    const afterMidnight = new Date("2027-01-01T00:05:00Z");
    const nextMorning = new Date("2027-01-01T09:00:00Z");
    const sentAt = new Date("2026-12-31T22:00:00Z");
    const twoDaysBefore = new Date("2026-12-30T15:00:00Z");

    for (const lang of ["en", "zh-CN"] as const) {
      expect(formatLongDay(beforeMidnight, lang, { now: beforeMidnight })).toBe(
        lang === "en" ? "Thursday 31 December" : "12月31日 星期四",
      );
      expect(formatLongDay(afterMidnight, lang, { now: afterMidnight })).toBe(
        lang === "en" ? "Friday 1 January" : "1月1日 星期五",
      );
      expect(formatDateTime(sentAt, lang, { now: beforeMidnight, twelveHour: false })).toBe(
        "22:00",
      );
      expect(formatDateTime(sentAt, lang, { now: nextMorning, twelveHour: false })).toBe(
        lang === "en" ? "31 Dec 2026, 22:00" : "2026年12月31日 22:00",
      );
      expect(dayOf(sentAt, beforeMidnight, lang, say(lang))).toMatch(
        lang === "en" ? /^Today/ : /^今天/,
      );
      expect(dayOf(sentAt, nextMorning, lang, say(lang))).toBe(
        lang === "en" ? "Yesterday" : "昨天",
      );
      expect(timeAgo(sentAt, beforeMidnight, lang, say(lang))).toMatch(
        lang === "en" ? /2 h ago/ : /2 小时前/,
      );
      expect(timeAgo(sentAt, nextMorning, lang, say(lang))).toBe(
        lang === "en" ? "yesterday" : "昨天",
      );
      expect(formatShortDate(twoDaysBefore, lang, { now: nextMorning })).toBe(
        lang === "en" ? "30 Dec 2026" : "2026年12月30日",
      );
      expect(whenDeleted({ deletedAt: sentAt.toISOString() }, nextMorning, lang, say(lang))).toBe(
        lang === "en" ? "Yesterday" : "昨天",
      );
    }
  });

  test("time zone switch London <-> Shanghai updates formatted times and dayZoneKey without restart", () => {
    const meetingUtc = "2026-10-14T22:00:00Z";
    process.env.TZ = "Europe/London"; // BST (UTC+1): 23:00 on 14 Oct
    expect(formatTime(meetingUtc, "en", { twelveHour: false })).toBe("23:00");
    const londonKey = dayZoneKey(new Date(meetingUtc));
    process.env.TZ = "Asia/Shanghai"; // CST (UTC+8): 06:00 on 15 Oct
    expect(formatTime(meetingUtc, "zh-CN", { twelveHour: false })).toBe("06:00");
    const shanghaiKey = dayZoneKey(new Date(meetingUtc));
    expect(shanghaiKey).not.toBe(londonKey);
    process.env.TZ = "Europe/London";
    expect(formatTime(meetingUtc, "en", { twelveHour: false })).toBe("23:00");
    expect(dayZoneKey(new Date(meetingUtc))).toBe(londonKey);
  });

  test("DST spring-forward and fall-back nights keep calendar days and daysLeft exact", () => {
    process.env.TZ = "Europe/London";
    // UK BST begins 2026-03-29 01:00 UTC (23-hour day): 28 Mar 23:30 GMT -> 29 Mar 23:30 BST (22:30 UTC)
    const beforeSpring = new Date("2026-03-28T23:30:00Z");
    const afterSpring = new Date("2026-03-29T22:30:00Z");
    expect(dayOf(beforeSpring, afterSpring, "en", say("en"))).toBe("Yesterday");
    expect(daysLeft({ deletedAt: beforeSpring.toISOString() }, afterSpring)).toBe(30);
    expect(
      daysLeft({ deletedAt: beforeSpring.toISOString() }, new Date(beforeSpring.getTime() + DAY)),
    ).toBe(29);

    // UK BST ends 2026-10-25 01:00 UTC (25-hour day)
    const beforeFall = new Date("2026-10-24T22:30:00Z"); // 23:30 BST
    const afterFall = new Date("2026-10-25T23:30:00Z"); // 23:30 GMT (25h later)
    expect(dayOf(beforeFall, afterFall, "en", say("en"))).toBe("Yesterday");
    expect(
      daysLeft({ deletedAt: beforeFall.toISOString() }, new Date(beforeFall.getTime() + DAY)),
    ).toBe(29);
  });
});
