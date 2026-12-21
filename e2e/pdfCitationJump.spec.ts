import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { TestHooks } from "../src/shared/testHooks";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  openDocumentAt,
  removeDataFolder,
} from "./app";

let data: string;
let sources: string;
test.beforeEach(async () => {
  data = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(data);
  await removeDataFolder(sources);
});

async function trackJumps(window: Page, destination: number) {
  await window.evaluate((page) => {
    const scroller = document.querySelector<HTMLElement>('[data-testid="pdf-scroller"]');
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    if (!scroller || !descriptor?.get || !descriptor.set) throw new Error("Missing scroll control");
    const state = {
      started: 0,
      writes: [] as { top: number; painted: boolean; elapsed: number }[],
    };
    (globalThis as typeof globalThis & { jumpWrites: typeof state }).jumpWrites = state;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get() {
        return descriptor.get?.call(this) as number;
      },
      set(top: number) {
        const previous = descriptor.get?.call(this) as number;
        if (Math.abs(top - previous) > 100) {
          const target = document.querySelector<HTMLElement>(`[data-page-number="${page}"]`);
          state.writes.push({
            top,
            painted: target?.dataset.drawn === "true",
            elapsed: performance.now() - state.started,
          });
        }
        descriptor.set?.call(this, top);
      },
    });
  }, destination);
}

async function prepared() {
  const file = join(sources, "Manual.pdf");
  await writeFile(
    file,
    buildPdf(Array.from({ length: 40 }, (_, i) => ({ lines: [`Evidence on page ${i + 1}.`] }))),
  );
  const running = await launchApp(data);
  await dismissChatSetup(running.window);
  await addDocuments(running.window, [file]);
  const documentId = await documentIdOf(running.window, "Manual");
  await openDocumentAt(running.window, { documentId, pageFrom: 1 });
  await expect(running.window.locator('[data-page-number="1"]')).toHaveAttribute(
    "data-drawn",
    "true",
  );
  return { ...running, documentId };
}

test("a distant Citation waits for paint for up to 300 ms", async () => {
  const { app, window, documentId } = await prepared();
  try {
    await trackJumps(window, 35);
    await window.evaluate((id) => {
      const state = (globalThis as typeof globalThis & { jumpWrites: { started: number } })
        .jumpWrites;
      const hooks = (globalThis as typeof globalThis & { incarnamindTestHooks?: TestHooks })
        .incarnamindTestHooks;
      if (!hooks) throw new Error("Missing test hooks");
      state.started = performance.now();
      hooks.openDocument({
        documentId: id,
        pageFrom: 35,
        pageTo: 35,
        quote: "Evidence on page 35.",
      });
    }, documentId);
    await expect(window.getByTestId("pdf-page-number")).toHaveValue("35");
    await expect(window.locator('[data-page-number="35"] [data-quote-highlight]')).toBeInViewport();
    const writes = await window.evaluate(
      () =>
        (
          globalThis as typeof globalThis & {
            jumpWrites: { writes: { painted: boolean; elapsed: number }[] };
          }
        ).jumpWrites.writes,
    );
    expect(writes.length).toBeGreaterThan(0);
    expect(
      writes.every((write) => write.painted || write.elapsed >= 300),
      JSON.stringify(writes),
    ).toBe(true);
  } finally {
    await app.close();
  }
});

test("two quick Citations land on the last page", async () => {
  const { app, window, documentId } = await prepared();
  try {
    await trackJumps(window, 35);
    await window.evaluate((id) => {
      const hooks = (globalThis as typeof globalThis & { incarnamindTestHooks?: TestHooks })
        .incarnamindTestHooks;
      if (!hooks) throw new Error("Missing test hooks");
      (globalThis as typeof globalThis & { jumpWrites: { started: number } }).jumpWrites.started =
        performance.now();
      hooks.openDocument({ documentId: id, pageFrom: 25 });
      hooks.openDocument({ documentId: id, pageFrom: 35 });
    }, documentId);
    await expect(window.getByTestId("pdf-page-number")).toHaveValue("35");
    const result = await window.evaluate(() => {
      const state = (
        globalThis as typeof globalThis & {
          jumpWrites: { writes: { top: number; painted: boolean; elapsed: number }[] };
        }
      ).jumpWrites;
      const first = document.querySelector<HTMLElement>('[data-page-number="25"]');
      if (!first) throw new Error("Missing page");
      return { writes: state.writes, firstTop: first.offsetTop, firstHeight: first.offsetHeight };
    });
    expect(result.writes.length).toBeGreaterThan(0);
    expect(
      result.writes.every((write) => write.painted || write.elapsed >= 300),
      JSON.stringify(result.writes),
    ).toBe(true);
    expect(
      result.writes.every(
        (write) =>
          write.top < result.firstTop - result.firstHeight ||
          write.top > result.firstTop + result.firstHeight,
      ),
      JSON.stringify(result),
    ).toBe(true);
  } finally {
    await app.close();
  }
});
