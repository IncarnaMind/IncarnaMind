import { writeFile } from "node:fs/promises";
import { type ElectronApplication, expect, type Page, type TestInfo } from "@playwright/test";
import { inspectFocus } from "../a11yAudit";

export async function sizeAuditWindow(
  app: ElectronApplication,
  window: Page,
  width: number,
  height: number,
) {
  const browserWindow = await app.browserWindow(window);
  await browserWindow.evaluate((win, size) => win.setContentSize(size.width, size.height), {
    width,
    height,
  });
  await expect
    .poll(
      async () => {
        const actual = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        return Math.max(Math.abs(actual.width - width), Math.abs(actual.height - height));
      },
      { timeout: 30_000 },
    )
    .toBeLessThanOrEqual(2);
}

interface SurfaceProbe {
  open: () => Promise<void>;
  close?: () => Promise<void>;
}

async function waitForLayoutToSettle(window: Page) {
  await expect
    .poll(
      () =>
        window.evaluate(async () => {
          const rectangles = () =>
            [
              ...document.querySelectorAll<HTMLElement>(
                '[data-testid="sidebar-panel"], [data-testid="tab-group"]',
              ),
            ].map((element) => {
              const r = element.getBoundingClientRect();
              return [r.x, r.y, r.width, r.height];
            });
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
          const before = rectangles();
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
          const after = rectangles();
          return (
            document
              .getAnimations()
              .every(
                (animation) =>
                  animation.playState !== "running" ||
                  animation.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
              ) && JSON.stringify(before) === JSON.stringify(after)
          );
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
  await window.waitForTimeout(500);
}

export async function measureScaling(
  app: ElectronApplication,
  window: Page,
  info: TestInfo,
  screen: string,
  scale: number,
  language: string,
  surfaceProbe?: SurfaceProbe,
) {
  const browserWindow = await app.browserWindow(window);
  const id = await browserWindow.evaluate((win) => win.id);
  const setZoom = async (level: number) => {
    await app.evaluate(
      ({ BrowserWindow, Menu }, { id: windowId, level }) => {
        const win = BrowserWindow.fromId(windowId);
        const menu = Menu.getApplicationMenu();
        const reset = menu?.getMenuItemById("view.resetZoom");
        const increase = menu?.getMenuItemById("view.zoomIn");
        if (!win || !reset || !increase) throw new Error("The app's zoom menu is unavailable.");
        reset.click(undefined, win, win.webContents);
        for (let step = 0; step < level * 2; step++)
          increase.click(undefined, win, win.webContents);
      },
      { id, level },
    );
  };
  for (const [width, height] of [
    [1280, 800],
    [900, 640],
  ] as const) {
    for (const level of width === 1280 ? [1, 2, 3, 4] : [1, 2]) {
      const zoom = 1.2 ** level;
      await setZoom(0);
      await sizeAuditWindow(app, window, width, height);
      let openError: string | null = null;
      try {
        await surfaceProbe?.open();
      } catch (error) {
        openError = String(error);
      }
      const focusBeforeZoom = await window.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || active === document.body) return false;
        const box = active.getBoundingClientRect();
        return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
      });
      await setZoom(level);
      const actualZoom = await browserWindow.evaluate((win) => win.webContents.getZoomFactor());
      if (Math.abs(actualZoom - zoom) > 0.01)
        throw new Error(`App zoom reached ${actualZoom}, expected ${zoom}.`);
      await window.waitForTimeout(200);
      try {
        await surfaceProbe?.open();
      } catch (error) {
        openError = String(error);
      }
      await waitForLayoutToSettle(window);
      const result = await window.evaluate((screenName) => {
        const viewport = { width: innerWidth, height: innerHeight, deviceScale: devicePixelRatio };
        const selector =
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="checkbox"], [role="switch"]';
        const label = (element: Element) =>
          element.getAttribute("data-testid") ??
          element.getAttribute("aria-label") ??
          ((element.textContent ?? "").trim().slice(0, 100) || element.tagName);
        const modal = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1);
        const items = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => {
          const style = getComputedStyle(element);
          const r = element.getBoundingClientRect();
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity) > 0 &&
            r.width > 0 &&
            r.height > 0 &&
            (!modal || modal.contains(element)) &&
            !element.closest('[aria-hidden="true"], [inert]')
          );
        });
        const visible = items.filter((element) => {
          const r = element.getBoundingClientRect();
          if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight)
            return false;
          let parent = element.parentElement;
          while (parent) {
            const style = getComputedStyle(parent);
            const clipsX = ["auto", "scroll", "hidden", "clip"].includes(style.overflowX);
            const clipsY = ["auto", "scroll", "hidden", "clip"].includes(style.overflowY);
            if (clipsX || clipsY) {
              const p = parent.getBoundingClientRect();
              if (
                (clipsX && (r.right <= p.left || r.left >= p.right)) ||
                (clipsY && (r.bottom <= p.top || r.top >= p.bottom))
              )
                return false;
            }
            parent = parent.parentElement;
          }
          return true;
        });
        const rect = (element: Element) => {
          const r = element.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const small = visible.flatMap((element) => {
          const box = rect(element);
          return box.width < 24 || box.height < 24 ? [{ label: label(element), box }] : [];
        });
        const outside = items.flatMap((element) => {
          const box = rect(element);
          let canX = false;
          let canY = false;
          let parent = element.parentElement;
          while (parent) {
            const style = getComputedStyle(parent);
            canX ||=
              ["auto", "scroll"].includes(style.overflowX) &&
              parent.scrollWidth > parent.clientWidth;
            canY ||=
              ["auto", "scroll"].includes(style.overflowY) &&
              parent.scrollHeight > parent.clientHeight;
            parent = parent.parentElement;
          }
          return (!canX && (box.x < -1 || box.x + box.width > innerWidth + 1)) ||
            (!canY && (box.y < -1 || box.y + box.height > innerHeight + 1))
            ? [{ label: label(element), box }]
            : [];
        });
        const overlaps: { first: string; second: string; area: number }[] = [];
        const layer = (element: Element) =>
          element.closest(
            'dialog, [role="dialog"], [role="menu"], [data-testid="claim-card"], [data-testid="own-ask-card"], [data-testid="settings"]',
          );
        for (let i = 0; i < visible.length; i++)
          for (let j = i + 1; j < visible.length; j++) {
            const a = visible[i];
            const b = visible[j];
            if (!a || !b || a.contains(b) || b.contains(a) || layer(a) !== layer(b)) continue;
            const x = a.getBoundingClientRect();
            const y = b.getBoundingClientRect();
            const area =
              Math.max(0, Math.min(x.right, y.right) - Math.max(x.left, y.left)) *
              Math.max(0, Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top));
            if (area > 4) overlaps.push({ first: label(a), second: label(b), area });
          }
        const clipped = [...document.querySelectorAll<HTMLElement>("body *")].flatMap((element) => {
          if (
            (modal && !modal.contains(element)) ||
            element.closest('.sr-only, [aria-hidden="true"]') ||
            !element.childNodes.length ||
            ![...element.childNodes].some(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            )
          )
            return [];
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          if (
            box.width <= 0 ||
            box.height <= 0 ||
            box.right <= 0 ||
            box.bottom <= 0 ||
            box.left >= innerWidth ||
            box.top >= innerHeight ||
            style.visibility === "hidden"
          )
            return [];
          const words = (element.textContent ?? "").trim().replace(/\s+/g, " ");
          const range = document.createRange();
          range.selectNodeContents(element);
          const textBoxes = [...range.getClientRects()];
          let cut = false;
          let canScrollX = false;
          let canScrollY = false;
          for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
            const appearance = getComputedStyle(parent);
            const title = parent.getAttribute("title") ?? parent.getAttribute("aria-label") ?? "";
            if (appearance.textOverflow === "ellipsis" || (words && title.includes(words)))
              return [];
            const bounds = parent.getBoundingClientRect();
            const clipsX = !canScrollX && ["hidden", "clip"].includes(appearance.overflowX);
            const clipsY = !canScrollY && ["hidden", "clip"].includes(appearance.overflowY);
            cut ||= textBoxes.some(
              (text) =>
                (clipsX && (text.left < bounds.left - 1 || text.right > bounds.right + 1)) ||
                (clipsY && (text.top < bounds.top - 1 || text.bottom > bounds.bottom + 1)),
            );
            canScrollX ||=
              ["auto", "scroll"].includes(appearance.overflowX) &&
              parent.scrollWidth > parent.clientWidth;
            canScrollY ||=
              ["auto", "scroll"].includes(appearance.overflowY) &&
              parent.scrollHeight > parent.clientHeight;
          }
          return cut ? [{ label: label(element), box: rect(element) }] : [];
        });
        const focus =
          document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? rect(document.activeElement)
            : null;
        const focusOutside =
          focus !== null &&
          (focus.x < 0 ||
            focus.y < 0 ||
            focus.x + focus.width > innerWidth ||
            focus.y + focus.height > innerHeight);
        const selection = globalThis.getSelection();
        const caret =
          document.activeElement instanceof HTMLElement &&
          document.activeElement.isContentEditable &&
          selection?.rangeCount
            ? selection.getRangeAt(0).getBoundingClientRect()
            : null;
        const caretOutside =
          caret !== null &&
          (caret.left < 0 ||
            caret.top < 0 ||
            caret.right > innerWidth ||
            caret.bottom > innerHeight);
        const root = document.scrollingElement;
        const expected = screenName.startsWith("settings-")
          ? '[data-testid="settings"]'
          : (
              {
                home: '[data-testid="home"]',
                "all-50": '[data-testid="all-page"]',
                "note-table-picture-change": '[data-testid="mind-editor"]',
                find: '[data-testid="find-bar"]',
                "lower-right-menu": '[role="menu"]',
                "export-dialog": '[data-testid="export-dialog"]',
                "pdf-beside-note": '[data-testid="viewer"]',
                "word-beside-note": '[data-testid="viewer"]',
                "note-conversation-ask": '[data-testid="own-ask-card"]',
                "checked-file-partly-supported": '[data-testid="claim-card"]',
                "meeting-recording": '[data-testid="meeting-sheet"]',
                "meeting-stopped": '[data-testid="meeting-sheet"]',
              } as Record<string, string>
            )[screenName];
        const surface = expected
          ? [...document.querySelectorAll<HTMLElement>(expected)].find((element) =>
              element.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
            )
          : null;
        const surfaceBox = surface?.getBoundingClientRect();
        const surfaceMissing =
          expected !== undefined &&
          (!surfaceBox ||
            surfaceBox.right <= 0 ||
            surfaceBox.bottom <= 0 ||
            surfaceBox.left >= innerWidth ||
            surfaceBox.top >= innerHeight);
        const besideMissing =
          screenName.endsWith("-beside-note") &&
          (surfaceMissing ||
            ![...document.querySelectorAll<HTMLElement>('[data-testid="mind-editor"]')].some(
              (editor) => {
                const bounds = editor.getBoundingClientRect();
                return (
                  editor.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
                  bounds.right > 0 &&
                  bounds.bottom > 0 &&
                  bounds.left < innerWidth &&
                  bounds.top < innerHeight
                );
              },
            ));
        const unreachable = surface
          ? [...surface.querySelectorAll<HTMLElement>(selector)].flatMap((element) => {
              if (
                !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
                element.matches(":disabled, [aria-disabled=true]")
              )
                return [];
              const bounds = element.getBoundingClientRect();
              if (!bounds.width || !bounds.height) return [];
              let canX = false;
              let canY = false;
              for (let parent = element.parentElement; parent; parent = parent.parentElement) {
                const style = getComputedStyle(parent);
                canX ||=
                  /auto|scroll/.test(style.overflowX) &&
                  parent.scrollWidth > parent.clientWidth + 1;
                canY ||=
                  /auto|scroll/.test(style.overflowY) &&
                  parent.scrollHeight > parent.clientHeight + 1;
                if (parent === surface) break;
              }
              const badX = (bounds.left < 0 || bounds.right > innerWidth) && !canX;
              const badY = (bounds.top < 0 || bounds.bottom > innerHeight) && !canY;
              return badX || badY ? [{ label: label(element), box: rect(element) }] : [];
            })
          : [];
        return {
          viewport,
          small,
          outside,
          overlaps,
          clipped,
          focusOutside,
          caretOutside,
          surfaceMissing,
          besideMissing,
          unreachable,
          horizontalScreen: !!root && root.scrollWidth > root.clientWidth + 1,
        };
      }, screen);
      const name = `${screen}-${language}-scale${scale}-${width}x${height}-level${level}`;
      const focus = await inspectFocus(window);
      const focusLostAfterZoom =
        level !== 0 &&
        focusBeforeZoom &&
        (focus.onBody || !focus.inViewport || result.caretOutside);
      const contentSize = await browserWindow.evaluate((win) => win.getContentSize());
      const sizeMismatch =
        Math.abs((contentSize[0] ?? 0) - width) > 2 ||
        Math.abs((contentSize[1] ?? 0) - height) > 2 ||
        Math.abs(result.viewport.width - width / actualZoom) > 1.1 ||
        Math.abs(result.viewport.height - height / actualZoom) > 1.1;
      const scaleMismatch = Math.abs(result.viewport.deviceScale - scale * actualZoom) > 0.05;
      const still = await browserWindow.evaluate(
        async (win): Promise<number[]> => [...(await win.webContents.capturePage()).toPNG()],
      );
      const png = Buffer.from(still);
      const imageSize = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
      await writeFile(info.outputPath(`${name}.png`), png);
      let closeError: string | null = null;
      try {
        await surfaceProbe?.close?.();
      } catch (error) {
        closeError = String(error);
      }
      await writeFile(
        info.outputPath(`${name}.json`),
        JSON.stringify(
          {
            screen,
            language,
            scale,
            width,
            height,
            zoom,
            level,
            actualZoom,
            contentSize,
            imageSize,
            sizeMismatch,
            scaleMismatch,
            ...result,
            focus,
            focusBeforeZoom,
            focusLostAfterZoom,
            openError,
            closeError,
          },
          null,
          2,
        ),
      );
    }
  }
  await setZoom(0);
  await sizeAuditWindow(app, window, 1280, 800);
}
