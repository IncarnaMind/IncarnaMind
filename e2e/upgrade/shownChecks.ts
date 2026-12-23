import { expect, type Locator, type Page } from "@playwright/test";
import type { CheckItem, CheckItemState } from "../../src/core/api";
import { openDocumentFromAll, searchAll } from "../all";
import { checkCard, motionSettled, noteCheck } from "../app";
import { openNote } from "./agents";
import { viaCore } from "./layout";
import { type NoteRead, readNote } from "./notes";

/** What the window shows of one checked Note or file, and what is stored of it. */
export interface ShownItem {
  name: string;
  kind: "note" | "file";
  id: string;
  state: Omit<CheckItemState, "item" | "targetId"> | null;
  button: { state: string | null; words: string };
  card: string;
  /** Each result shown beside its sentence or in the card's list: its mark, and its words. */
  marks: Record<string, string>[];
  read: NoteRead | null;
}

export interface ShownChecks {
  home: { next: string; recent: string[] };
  all: string[];
  items: ShownItem[];
}

const FRONT = '[data-testid="tab-group"][data-focused]';

/** The Check button of the Note or the file in front, with another beside it or not. */
export const checkInFront = (window: Page, kind: "note" | "file"): Locator =>
  kind === "note"
    ? noteCheck(window.locator(FRONT))
    : window.locator(`${FRONT} [data-testid="file-check"] [data-testid="note-check"]`);

/** Opens a file from All, narrowing by its name so a long list shows it. */
export async function openFile(window: Page, name: string): Promise<void> {
  await searchAll(window, name);
  await openDocumentFromAll(window, name);
}

const words = async (at: Locator): Promise<string> =>
  (await at.count()) === 0
    ? ""
    : ((await at.first().innerText()).replace(/\s+/g, " ").trim() as string);

const marksIn = (window: Page, scope: string) =>
  window.locator(`${scope} [data-testid="claim-mark"]`).evaluateAll((all) =>
    all.map((each) => ({
      claim: each.getAttribute("data-claim") ?? "",
      mark: each.getAttribute("data-check") ?? "",
      quiet: String(each.hasAttribute("data-quiet")),
      says: each.getAttribute("aria-label") ?? "",
    })),
  );

export async function seeHome(window: Page): Promise<ShownChecks["home"]> {
  if (await window.locator('[data-testid="sidebar-panel"][data-hidden="true"]').count())
    await window.getByTestId("sidebar-toggle").first().click();
  await window.getByTestId("sidebar-home").click();
  await expect(window.getByTestId("home-recent").first()).toBeVisible();
  await motionSettled(window);
  return {
    next: await words(window.getByTestId("home-next-step")),
    recent: (await window.getByTestId("home-recent-row").allInnerTexts()).map((row) =>
      row.replace(/\s+/g, " ").trim(),
    ),
  };
}

/** All's rows that say something of a check, each with its item's id. */
export async function seeAll(window: Page): Promise<string[]> {
  await searchAll(window, "");
  const seen = new Map<string, string>();
  const scroller = window.getByTestId("all-scroller");
  await scroller.evaluate((element) => element.scrollTo(0, 0));
  for (let at = 0; at < 60; at++) {
    await window.waitForTimeout(120);
    const rows = await window
      .locator('[data-testid="all-row"], [data-testid="all-card"]')
      .evaluateAll((all) =>
        all.map((each) => [
          each.getAttribute("data-item") ?? "",
          (each as HTMLElement).innerText.replace(/\s+/g, " ").trim(),
        ]),
      );
    for (const [key, text] of rows) if (key) seen.set(key, text ?? "");
    const end = await scroller.evaluate((element) => {
      element.scrollBy(0, element.clientHeight * 0.8);
      return element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
    });
    if (end && at > 0) break;
  }
  return [...seen].map(([key, text]) => `${key} ${text}`).sort();
}

/** Opens each item as the person does, and reads its Check button, its card and its marks. */
export async function seeItem(
  window: Page,
  item: { name: string; kind: "note" | "file"; id: string },
  still?: (name: string) => Promise<void>,
): Promise<ShownItem> {
  const asked: CheckItem =
    item.kind === "note"
      ? { kind: "note", mindId: item.id }
      : { kind: "file", documentId: item.id };
  if (item.kind === "note") await openNote(window, item.name);
  else await openFile(window, item.name);
  const button = checkInFront(window, item.kind);
  await expect(button).toBeVisible();
  await motionSettled(window);
  await window.waitForTimeout(1_500);
  const shown = { state: await button.getAttribute("data-state"), words: await words(button) };
  const fileMarks = await marksIn(window, `${FRONT} [data-testid="file-check-marks"]`);
  const noteMarks = await marksIn(window, `${FRONT} [data-testid="mind-pane"]`);
  await still?.(item.name);
  let card = "";
  let rows: Record<string, string>[] = [];
  if (item.kind === "note") card = await words(await checkCard(window, window.locator(FRONT)));
  else if (shown.state !== "check") {
    const fileCard = window.getByTestId("file-check-card");
    if (!(await fileCard.isVisible())) await button.click();
    if (await fileCard.isVisible().catch(() => false)) {
      await motionSettled(window);
      card = await words(fileCard);
      rows = await fileCard.getByTestId("file-check-item").evaluateAll((all) =>
        all.map((each) => ({
          mark: each.getAttribute("data-state") ?? "",
          says: (each as HTMLElement).innerText.replace(/\s+/g, " ").trim(),
        })),
      );
    }
  }
  await still?.(`${item.name}-card`);
  await window.keyboard.press("Escape");
  const { state, stored } = await viaCore(
    window,
    async (core, given) => {
      const [now] = await core.checkStates([given]);
      let kept: number[] | null = null;
      if (given.kind === "file") {
        const doc = await core.readCheckDoc(given);
        kept = doc ? Array.from(doc.state) : null;
      } else if (given.kind === "note") {
        const opened = await core.openMind(given.mindId);
        kept = Array.from(opened.state);
        await core.closeMind(given.mindId);
      }
      return { state: now ?? null, stored: kept };
    },
    asked,
  );
  const {
    item: _item,
    targetId: _target,
    ...kept
  } = state ?? {
    item: asked,
    targetId: null,
    kind: "not-checked" as const,
    done: 0,
    total: 0,
    look: 0,
    checkedAt: null,
  };
  return {
    ...item,
    state: state ? kept : null,
    button: shown,
    card,
    marks: item.kind === "note" ? noteMarks : [...fileMarks, ...rows],
    read: stored ? readNote(new Uint8Array(stored)) : null,
  };
}
