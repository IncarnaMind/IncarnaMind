import { writeFile } from "node:fs/promises";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import { setWindowSize } from "../app";

export async function measureScaling(
  app: ElectronApplication,
  window: Page,
  info: TestInfo,
  screen: string,
  scale: number,
  language: string,
) {
  for (const [width, height] of [
    [1280, 800],
    [900, 640],
  ] as const) {
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1),
    );
    await setWindowSize(app, window, width, height);
    for (const zoom of [1, 5]) {
      await app.evaluate(
        ({ BrowserWindow }, factor) =>
          BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(factor),
        zoom,
      );
      await window.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const result = await window.evaluate(() => {
        const viewport = { width: innerWidth, height: innerHeight, deviceScale: devicePixelRatio };
        const selector =
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="checkbox"], [role="switch"]';
        const label = (element: Element) =>
          element.getAttribute("data-testid") ??
          element.getAttribute("aria-label") ??
          (element.textContent ?? "").trim().slice(0, 100) ??
          element.tagName;
        const items = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => {
          const style = getComputedStyle(element);
          const r = element.getBoundingClientRect();
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            Number(style.opacity) > 0 &&
            r.width > 0 &&
            r.height > 0 &&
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
            if (
              ["auto", "scroll", "hidden", "clip"].includes(style.overflowX) ||
              ["auto", "scroll", "hidden", "clip"].includes(style.overflowY)
            ) {
              const p = parent.getBoundingClientRect();
              if (r.right <= p.left || r.left >= p.right || r.bottom <= p.top || r.top >= p.bottom)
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
        const outside = visible.flatMap((element) => {
          const box = rect(element);
          return box.x < -1 ||
            box.y < -1 ||
            box.x + box.width > innerWidth + 1 ||
            box.y + box.height > innerHeight + 1
            ? [{ label: label(element), box }]
            : [];
        });
        const overlaps: { first: string; second: string; area: number }[] = [];
        for (let i = 0; i < visible.length; i++)
          for (let j = i + 1; j < visible.length; j++) {
            const a = visible[i];
            const b = visible[j];
            if (!a || !b || a.contains(b) || b.contains(a)) continue;
            const x = a.getBoundingClientRect();
            const y = b.getBoundingClientRect();
            const area =
              Math.max(0, Math.min(x.right, y.right) - Math.max(x.left, y.left)) *
              Math.max(0, Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top));
            if (area > 4) overlaps.push({ first: label(a), second: label(b), area });
          }
        const clipped = [...document.querySelectorAll<HTMLElement>("body *")].flatMap((element) => {
          if (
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
          if (style.textOverflow === "ellipsis" || element.closest("[title], [aria-label]"))
            return [];
          if (
            !["hidden", "clip"].includes(style.overflowX) &&
            !["hidden", "clip"].includes(style.overflowY)
          )
            return [];
          return element.scrollWidth > element.clientWidth + 1 ||
            element.scrollHeight > element.clientHeight + 1
            ? [{ label: label(element), box: rect(element) }]
            : [];
        });
        const focus =
          document.activeElement instanceof HTMLElement ? rect(document.activeElement) : null;
        const focusOutside =
          focus !== null &&
          (focus.x < 0 ||
            focus.y < 0 ||
            focus.x + focus.width > innerWidth ||
            focus.y + focus.height > innerHeight);
        const root = document.scrollingElement;
        return {
          viewport,
          small,
          outside,
          overlaps,
          clipped,
          focusOutside,
          horizontalScreen: !!root && root.scrollWidth > root.clientWidth + 1,
        };
      });
      const name = `${screen}-${language}-scale${scale}-${width}x${height}-zoom${zoom}`;
      await window.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
      await writeFile(
        info.outputPath(`${name}.json`),
        JSON.stringify({ screen, language, scale, width, height, zoom, ...result }, null, 2),
      );
    }
  }
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1),
  );
  await setWindowSize(app, window, 1280, 800);
}
