import { type ElectronApplication, type Page, test } from "@playwright/test";

const CLIPBOARD_KEYS =
  /^(?:(?:ControlOrMeta|Control|Meta)\+(?:(?:Key)?[cx]|(?:Shift\+)?(?:Key)?v|Insert)|Shift\+(?:Insert|Delete))$/i;
const CLIPBOARD_CALLS = /\bclipboard\b|\.(?:copy|cut|paste|pasteAndMatchStyle)\(/;

/**
 * Whether specs may use this computer's clipboard: on GitHub's machines, and where
 * INCARNAMIND_SPECS_CLIPBOARD is 1. Set to 0, it keeps them off GitHub's too.
 */
const mayUseClipboard = () =>
  (process.env.INCARNAMIND_SPECS_CLIPBOARD ?? (process.env.GITHUB_ACTIONS ? "1" : "0")) === "1";

/**
 * Keeps a launched app off this computer's clipboard, whose words a person may still need: a spec
 * once replaced them. A test that presses copy, cut or paste, or asks the app for the clipboard, is
 * skipped there, and a Copy button copies nothing. Every way to launch the app calls this.
 */
export async function guardClipboard(
  app: ElectronApplication,
  guarded = !mayUseClipboard(),
): Promise<void> {
  if (!guarded) return;
  const evaluate = app.evaluate.bind(app) as (run: unknown, argument?: unknown) => Promise<unknown>;
  app.evaluate = ((run: unknown, argument?: unknown) => {
    if (CLIPBOARD_CALLS.test(String(run))) skipForClipboard();
    return evaluate(run, argument);
  }) as typeof app.evaluate;
  app.on("window", guardKeys);
  await app.context().addInitScript(sealPage);
  for (const page of app.windows()) {
    guardKeys(page);
    await page.evaluate(sealPage);
  }
}

function skipForClipboard(): void {
  test.skip(true, "uses the clipboard: run it on GitHub");
}

function guardKeys(page: Page): void {
  const press = page.keyboard.press.bind(page.keyboard);
  page.keyboard.press = async (key, options) => {
    if (CLIPBOARD_KEYS.test(key)) skipForClipboard();
    await press(key, options);
  };
}

/** Runs in the page. A spec's own stand-in for the clipboard, put in later, takes its place. */
function sealPage(): void {
  if (navigator.clipboard) {
    Object.assign(navigator.clipboard, {
      write: async () => undefined,
      writeText: async () => undefined,
      read: async () => [],
      readText: async () => "",
    });
  }
  const run = document.execCommand.bind(document);
  document.execCommand = (command, ...rest) =>
    !/^(copy|cut|paste)$/i.test(command) && run(command, ...rest);
  // Keys pressed on a locator, which don't go through the page's keyboard.
  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted || event.altKey) return;
      const command = event.metaKey || event.ctrlKey;
      if (!command && !event.shiftKey) return;
      if (!(command ? /^(c|x|v|insert)$/i : /^(insert|delete)$/i).test(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    { capture: true },
  );
}
