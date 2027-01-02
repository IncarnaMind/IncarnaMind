import type {
  ComparedPart,
  ComparisonRow,
  ItemVersion,
  ItemVersionList,
  VersionCheckState,
} from "../../../../core/api";
import type { Language } from "../../../../core/language";
import { daysAfter, formatDateTime, formatShortDate, formatTime } from "../../../../shared/dates";
import type { MessageKey, MessageParams } from "../../../../shared/i18n";

type Translate = (key: MessageKey, params?: MessageParams) => string;

/** The chip label in the tab header ("Version 5", "第 5 版", or "3 Dec version" / "12月3日的版本"). */
export function versionChipLabel(
  list: ItemVersionList,
  active: ItemVersion | null,
  language: Language,
  t: Translate,
  now = new Date(),
): string {
  const shown = active ?? list.versions[0];
  if (!shown) return t("versions.list.label");
  if (list.numbered && shown.number !== null) {
    return t("versions.chip.numbered", { n: new Intl.NumberFormat(language).format(shown.number) });
  }
  if (list.numbered && shown.autosave) {
    return t("versions.row.autosave");
  }
  return t("versions.chip.dated", {
    date: formatShortDate(shown.createdAt, language, { now }),
  });
}

/** Day group heading ("Today", "Yesterday", "4 Dec" / "今天", "昨天", "12月4日"). */
export function versionDayHeading(
  iso: string,
  language: Language,
  t: Translate,
  now = new Date(),
): string {
  const diff = daysAfter(iso, now);
  if (diff === 0) return t("versions.day.today");
  if (diff === -1) return t("versions.day.yesterday");
  return formatShortDate(iso, language, { now });
}

/** Calendar day key in local time so versions on the same day group together. */
export function versionDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Time shown inside a day group ("15:42"), or full date+time for the top viewing bar. */
export function versionMoment(
  iso: string,
  language: Language,
  mode: "time" | "bar",
  t: Translate,
  now = new Date(),
): string {
  if (mode === "time") return formatTime(iso, language, { now });
  const diff = daysAfter(iso, now);
  if (diff === 0) {
    const time = formatTime(iso, language, { now });
    return language === "zh-CN"
      ? `${t("versions.day.today")} ${time}`
      : `${t("versions.day.today")}, ${time}`;
  }
  if (diff === -1) {
    const time = formatTime(iso, language, { now });
    return language === "zh-CN"
      ? `${t("versions.day.yesterday")} ${time}`
      : `${t("versions.day.yesterday")}, ${time}`;
  }
  return formatDateTime(iso, language, { now });
}

/** Short identifier for a version ("Version 4", "Version 3 · Before CFO", "Current · 3 Dec"). */
export function versionTitle(
  version: ItemVersion,
  numbered: boolean,
  language: Language,
  t: Translate,
  now = new Date(),
): string {
  if (numbered) {
    const base =
      version.number !== null
        ? t("versions.row.numbered", { n: new Intl.NumberFormat(language).format(version.number) })
        : t("versions.row.autosave");
    const parts = [base];
    if (version.name) parts.push(version.name);
    if (version.current) parts.push(t("versions.row.current"));
    return parts.join(" · ");
  }
  const date = formatShortDate(version.createdAt, language, { now });
  return version.current ? `${t("versions.row.current")} · ${date}` : date;
}

/** Plain description of who made a version (without the timestamp). */
export function versionActorLabel(
  version: ItemVersion,
  totalVersions: number,
  language: Language,
  t: Translate,
): string {
  const { actor } = version;
  const formatNum = (n: number) => new Intl.NumberFormat(language).format(n);
  switch (actor.kind) {
    case "user":
      return t("versions.actor.user");
    case "assistant":
      return actor.request
        ? t("versions.actor.aiRequest", {
            agent: t("versions.actor.assistant"),
            request: actor.request,
          })
        : t("versions.actor.assistant");
    case "ai":
      return actor.request
        ? t("versions.actor.aiRequest", { agent: actor.agent || "AI", request: actor.request })
        : t("versions.actor.ai", { agent: actor.agent || "AI" });
    case "export": {
      const lower = actor.file?.toLowerCase() ?? "";
      if (lower.endsWith(".docx")) return t("versions.actor.export.word");
      if (lower.endsWith(".pdf")) return t("versions.actor.export.pdf");
      return actor.file
        ? t("versions.actor.export.file", { file: actor.file })
        : t("versions.actor.export.word");
    }
    case "restore":
      if (actor.fromNumber !== null) {
        return t("versions.actor.restore.number", { n: formatNum(actor.fromNumber) });
      }
      if (actor.fromName) {
        return t("versions.actor.restore.name", { name: actor.fromName });
      }
      if (actor.fromAutosaveAt && !Number.isNaN(Date.parse(actor.fromAutosaveAt))) {
        return t("versions.actor.restore.autosave", {
          time: formatDateTime(actor.fromAutosaveAt, language, {
            now: new Date(version.createdAt),
          }),
        });
      }
      return t("versions.actor.restore.plain");
    case "original":
      return t("versions.actor.original");
    case "disk":
      if (version.current) {
        return totalVersions > 1 ? t("versions.actor.disk.changed") : t("versions.actor.original");
      }
      if (actor.citedCount > 0) {
        return t(
          actor.citedCount === 1
            ? "versions.actor.disk.cited.one"
            : "versions.actor.disk.cited.other",
          { count: formatNum(actor.citedCount) },
        );
      }
      // A numbered version is an AI's file's, kept whole rather than as text (#5002).
      return t(
        version.number === null ? "versions.actor.disk.kept" : "versions.actor.disk.changed",
      );
    case "web": {
      const base = actor.fetchedAgain
        ? t("versions.actor.web.fetchedAgain")
        : t("versions.actor.web.saved");
      if (actor.citedCount > 0) {
        const cited = t(
          actor.citedCount === 1
            ? "versions.actor.disk.cited.one"
            : "versions.actor.disk.cited.other",
          { count: formatNum(actor.citedCount) },
        );
        return `${base} · ${cited}`;
      }
      return base;
    }
  }
}

/** Subtitle line under a row's title: who made it + time (for numbered/web items) or who alone. */
export function versionRowMetaParts(
  version: ItemVersion,
  list: ItemVersionList,
  language: Language,
  t: Translate,
  now = new Date(),
): { actor: string; time: string } {
  const actor = versionActorLabel(version, list.versions.length, language, t);
  const time =
    !list.numbered && list.storeKind === "document"
      ? ""
      : versionMoment(version.createdAt, language, "time", t, now);
  return { actor, time };
}

/** Label and visual tone for a version's check state pill. */
export function versionCheckBadge(
  check: VersionCheckState | null,
  language: Language,
  t: Translate,
): { label: string; tone: "ok" | "warn" | "neutral" } | null {
  if (!check) return null;
  if (check.status === "checked") return { label: t("versions.check.checked"), tone: "ok" };
  if (check.status === "partly") return { label: t("checks.head.partly"), tone: "neutral" };
  if (check.status === "notFound") {
    return {
      label: t(check.count === 1 ? "health.state.notFound.one" : "health.state.notFound", {
        count: new Intl.NumberFormat(language).format(check.count),
      }),
      tone: "neutral",
    };
  }
  if (check.status === "issues") {
    return {
      label: t(check.count === 1 ? "versions.check.issues.one" : "versions.check.issues.other", {
        count: new Intl.NumberFormat(language).format(check.count),
      }),
      tone: "warn",
    };
  }
  return { label: t("versions.check.unchecked"), tone: "neutral" };
}

/** Merges a paired comparison row (earlier `left` + current `right`) into one inline diff stream. */
export function mergeRowParts(row: ComparisonRow): ComparedPart[] {
  if (!row.changed) return [...((row.right ?? row.left)?.parts ?? [])];
  if (!row.left) return [...(row.right?.parts ?? [])];
  if (!row.right) return [...row.left.parts];
  const merged: ComparedPart[] = [];
  const left = row.left.parts;
  const right = row.right.parts;
  let i = 0;
  let j = 0;
  let lOff = 0;
  let rOff = 0;
  while (i < left.length || j < right.length) {
    while (i < left.length && left[i]?.change === "removed") {
      const part = left[i++];
      lOff = 0;
      if (part) merged.push(part);
    }
    while (j < right.length && right[j]?.change === "added") {
      const part = right[j++];
      rOff = 0;
      if (part) merged.push(part);
    }
    const l = left[i];
    const r = right[j];
    if (l && r) {
      if (l.kind === "text" && r.kind === "text") {
        const lRem = l.text.slice(lOff);
        const rRem = r.text.slice(rOff);
        if (lRem.length <= rRem.length) {
          if (lRem.length > 0) merged.push({ kind: "text", text: lRem, change: "same" });
          i++;
          lOff = 0;
          rOff += lRem.length;
          if (rOff >= r.text.length) {
            j++;
            rOff = 0;
          }
        } else {
          if (rRem.length > 0) merged.push({ kind: "text", text: rRem, change: "same" });
          j++;
          rOff = 0;
          lOff += rRem.length;
        }
      } else {
        merged.push(r);
        i++;
        j++;
        lOff = 0;
        rOff = 0;
      }
    } else if (l) {
      merged.push(l.kind === "text" && lOff > 0 ? { ...l, text: l.text.slice(lOff) } : l);
      i++;
      lOff = 0;
    } else if (r) {
      merged.push(r.kind === "text" && rOff > 0 ? { ...r, text: r.text.slice(rOff) } : r);
      j++;
      rOff = 0;
    }
  }
  return merged;
}
