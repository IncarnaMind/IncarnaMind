import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";

export const DATABASE_FILE = "incarnamind.db";

/**
 * Where an upgrade pass keeps its profiles, their copies and what each held: one folder in the
 * system's temporary folder, which the earlier version's run fills and the newer version's reads.
 */
export const UPGRADE_ROOT =
  process.env.INCARNAMIND_UPGRADE_ROOT ?? join(tmpdir(), "incarnamind-upgrade");

/** "full": the month of use a release is checked with; "small": the same kinds, a tenth of each. */
const FULL = process.env.INCARNAMIND_UPGRADE_SIZE === "full";

export interface ProfileSize {
  documents: number;
  /** Of the Documents, how many are in each Linked folder; the rest are added. */
  linked: [number, number];
  notes: number;
  citations: number;
  /** Paragraphs of the longest Note: about eight to a page. */
  longParagraphs: number;
}

export const PROFILES = {
  en: FULL
    ? { documents: 300, linked: [40, 20], notes: 60, citations: 900, longParagraphs: 640 }
    : { documents: 30, linked: [6, 4], notes: 6, citations: 90, longParagraphs: 64 },
  zh: FULL
    ? { documents: 60, linked: [10, 5], notes: 12, citations: 120, longParagraphs: 80 }
    : { documents: 12, linked: [3, 2], notes: 3, citations: 24, longParagraphs: 16 },
} as const satisfies Record<string, ProfileSize>;
export type ProfileName = keyof typeof PROFILES;
export const LANGUAGES: Record<ProfileName, "en" | "zh-CN"> = { en: "en", zh: "zh-CN" };

/** A large Library, for what the first start after an update takes: most of it in a Linked folder. */
export const LARGE = FULL
  ? { documents: 2_000, linked: 1_600, notes: 200, lines: 40 }
  : { documents: 200, linked: 160, notes: 20, lines: 40 };

/** Profiles with a conversation and a Comparison table the earlier version's assistant made. */
export const OLD_WORK = {
  en: { profile: "old-en", question: "When do spring tides happen?", note: "Shortlist" },
  "zh-CN": { profile: "old-zh", question: "大潮什么时候出现？", note: "供应商短名单" },
} as const;

/** A profile's folders: the app's data folder and home folder, and the files it was given. */
export const profileDirs = (base: string, profile: string) => ({
  data: join(base, profile, "data"),
  home: join(base, profile, "home"),
  added: join(base, profile, "added"),
  linked: [join(base, profile, "Field notes"), join(base, profile, "Contracts")] as const,
});

/** As the earlier version left each profile; the newer version opens copies of these. */
export const SNAPSHOTS = join(UPGRADE_ROOT, "snapshots");
export const manifestPath = (snapshot: string) => join(UPGRADE_ROOT, `${snapshot}.json`);

/**
 * Runs `run` with the core's bridge in the window, as the renderer reaches it. Playwright hands
 * `run` the argument as it arrives in the page, which for the plain data given here is `arg`.
 */
export const viaCore = async <T, A>(
  window: Page,
  run: (core: CoreBridge, arg: A) => Promise<T>,
  arg: A,
): Promise<T> => {
  const core = await window.evaluateHandle(
    () => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind,
  );
  return core.evaluate(run as (core: CoreBridge, arg: unknown) => Promise<T>, arg);
};
