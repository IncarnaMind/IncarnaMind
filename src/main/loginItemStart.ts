export const OPENED_AT_LOGIN = "--opened-at-login";

/** Electron's `app`, as far as login items go. */
export interface LoginItemApp {
  getLoginItemSettings(options?: { args?: string[] }): {
    openAtLogin: boolean;
    wasOpenedAtLogin?: boolean;
    status?: string;
    /**
     * Windows: false once the User disabled the app in Task Manager's startup list. Always false
     * on other systems.
     */
    executableWillLaunchAtLogin?: boolean;
  };
  setLoginItemSettings(settings: { openAtLogin: boolean; args?: string[] }): void;
}

/**
 * Whether this copy uses the system's login items: only the app as released, on the data folder
 * the system opens it on (#3758); a new data folder's first start registers it.
 */
export const usesSystemLoginItems = (copy: {
  packaged: boolean;
  testBuild: boolean;
  otherDataFolder: boolean;
}): boolean => copy.packaged && !copy.testBuild && !copy.otherDataFolder;

/** Whether this start was the system opening IncarnaMind at login; `app` only where the system's login items are used. */
export function openedAtLogin(
  platform: NodeJS.Platform,
  argv: readonly string[],
  app: LoginItemApp | null,
): boolean {
  if (argv.includes(OPENED_AT_LOGIN)) return true;
  return platform === "darwin" && app?.getLoginItemSettings().wasOpenedAtLogin === true;
}
